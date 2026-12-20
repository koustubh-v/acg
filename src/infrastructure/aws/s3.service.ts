import crypto from 'crypto';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl as presignS3Url } from '@aws-sdk/s3-request-presigner';
import { getAwsConfig } from './aws.config.js';
import { getS3Client } from './aws.clients.js';
import { logStructured, redactSensitiveData } from './logger.js';
import type { IntegrationProbeResult, StorageProvider, StoredObject, UploadRequest } from './types.js';

const ALLOWED_CONTENT_TYPES = new Set([
  'application/json',
  'application/x-ndjson',
  'application/jsonl',
  'text/plain',
  'text/csv',
]);

export function buildCatalogSnapshotKey(merchantId: string, snapshotId: string, date: Date = new Date()): string {
  const isoDate = date.toISOString().slice(0, 10);
  return `catalogs/${merchantId}/${isoDate}/${snapshotId}.json`;
}

export function buildAuditArchiveKey(tenantId: string, batchId: string, date: Date = new Date()): string {
  const year = date.getUTCFullYear().toString();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `audit/${tenantId}/${year}/${month}/${day}/${batchId}.jsonl`;
}

export function buildReportKey(merchantId: string, reportId: string): string {
  return `reports/${merchantId}/${reportId}.json`;
}

export function computeSha256(data: Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export class S3StorageProvider implements StorageProvider {
  public readonly name = 'aws-s3';
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(bucket?: string, client?: S3Client) {
    const cfg = getAwsConfig();
    const resolvedBucket = bucket ?? cfg.s3.auditBucket ?? cfg.s3.catalogBucket;
    if (!resolvedBucket) {
      throw new Error('No S3 bucket configured. Set AWS_S3_AUDIT_BUCKET or AWS_S3_CATALOG_BUCKET.');
    }
    this.bucket = resolvedBucket;
    this.client = client ?? getS3Client();
  }

  async upload(request: UploadRequest): Promise<StoredObject> {
    const cfg = getAwsConfig();
    if (!ALLOWED_CONTENT_TYPES.has(request.contentType)) {
      throw new Error(`Unsupported content type for S3 upload: ${request.contentType}`);
    }

    const buffer = typeof request.body === 'string' ? Buffer.from(request.body, 'utf8') : request.body;
    if (buffer.byteLength > cfg.s3.maxUploadBytes) {
      throw new Error(`Upload exceeds configured max size (${buffer.byteLength} > ${cfg.s3.maxUploadBytes} bytes).`);
    }

    const sha256 = computeSha256(buffer);
    const result = await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: request.key,
        Body: buffer,
        ContentType: request.contentType,
        ServerSideEncryption: 'AES256',
        Metadata: {
          ...(request.metadata ?? {}),
          sha256,
        },
      }),
    );

    logStructured('INFO', {
      service: 'acg-s3-storage',
      outcome: 'success',
      message: `Uploaded object to s3://${this.bucket}/${request.key}`,
      details: { sizeBytes: buffer.byteLength, sha256, contentType: request.contentType },
    });

    return {
      key: request.key,
      bucket: this.bucket,
      contentType: request.contentType,
      sizeBytes: buffer.byteLength,
      sha256,
      etag: result.ETag,
      versionId: result.VersionId,
    };
  }

  async download(key: string): Promise<StoredObject> {
    const result = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
      }),
    );

    if (!result.Body) {
      throw new Error(`S3 object "${key}" returned empty body.`);
    }

    const byteArray = await result.Body.transformToByteArray();
    const buffer = Buffer.from(byteArray);
    const sha256 = computeSha256(buffer);

    const expectedSha = result.Metadata?.['sha256'];
    if (expectedSha && expectedSha !== sha256) {
      throw new Error(`Integrity check failed for S3 object "${key}": checksum mismatch.`);
    }

    return {
      key,
      bucket: this.bucket,
      body: buffer,
      contentType: result.ContentType ?? 'application/octet-stream',
      sizeBytes: buffer.byteLength,
      sha256,
      etag: result.ETag,
      versionId: result.VersionId,
    };
  }

  async delete(key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: key,
      }),
    );
  }

  async getSignedUrl(key: string, expiresInSeconds?: number): Promise<string> {
    const cfg = getAwsConfig();
    const ttl = Math.min(3600, Math.max(60, expiresInSeconds ?? cfg.s3.signedUrlTtlSeconds));
    return presignS3Url(
      this.client,
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
      }),
      { expiresIn: ttl },
    );
  }

  async archiveAuditBatch(
    tenantId: string,
    batchId: string,
    events: Array<Record<string, unknown>>,
    date: Date = new Date(),
  ): Promise<StoredObject> {
    // Redact any accidental sensitive fields before persisting to S3
    const sanitizedLines = events.map((evt) => JSON.stringify(redactSensitiveData(evt)));
    const key = buildAuditArchiveKey(tenantId, batchId, date);
    return this.upload({
      key,
      body: sanitizedLines.join('\n') + (sanitizedLines.length > 0 ? '\n' : ''),
      contentType: 'application/x-ndjson',
      metadata: {
        tenantId,
        batchId,
        recordCount: String(events.length),
        archivedAt: date.toISOString(),
      },
    });
  }

  async snapshotMerchantCatalog(
    merchantId: string,
    snapshotId: string,
    products: unknown[],
    date: Date = new Date(),
  ): Promise<StoredObject> {
    const key = buildCatalogSnapshotKey(merchantId, snapshotId, date);
    const body = JSON.stringify({
      snapshotId,
      merchantId,
      capturedAt: date.toISOString(),
      productCount: products.length,
      products,
    }, null, 2);

    return this.upload({
      key,
      body,
      contentType: 'application/json',
      metadata: {
        merchantId,
        snapshotId,
        productCount: String(products.length),
      },
    });
  }

  async healthCheck(): Promise<IntegrationProbeResult> {
    const cfg = getAwsConfig();
    if (!cfg.s3.enabled) {
      return {
        service: 's3',
        enabled: false,
        configured: Boolean(cfg.s3.auditBucket || cfg.s3.catalogBucket),
        status: 'disabled',
        message: 'Amazon S3 archival storage is disabled.',
      };
    }

    const started = Date.now();
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
      return {
        service: 's3',
        enabled: true,
        configured: true,
        status: 'healthy',
        latencyMs: Date.now() - started,
        message: `Bucket "${this.bucket}" is reachable.`,
        details: { bucket: this.bucket },
      };
    } catch (err) {
      return {
        service: 's3',
        enabled: true,
        configured: true,
        status: 'unavailable',
        latencyMs: Date.now() - started,
        message: `S3 probe failed for bucket "${this.bucket}": ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
