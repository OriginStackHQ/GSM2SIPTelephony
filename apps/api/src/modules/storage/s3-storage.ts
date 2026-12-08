import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { ObjectStorage } from "./storage.service.js";

export interface S3StorageConfig {
  bucket: string;
  region: string;
  endpoint: string;
  /** Host used in presigned URLs when it differs from the internal endpoint. */
  publicEndpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}

/** 404/NoSuchKey means the object is already gone. */
function isNotFound(e: unknown): boolean {
  const err = e as { name?: string; $metadata?: { httpStatusCode?: number } };
  return (
    err?.name === "NoSuchKey" ||
    err?.name === "NotFound" ||
    err?.$metadata?.httpStatusCode === 404
  );
}

/** S3 (or any S3-compatible store) implementation of `ObjectStorage`. */
export class S3ObjectStorage implements ObjectStorage {
  private readonly bucket: string;
  private readonly client: S3Client;
  private readonly presignClient: S3Client;

  constructor(config: S3StorageConfig) {
    this.bucket = config.bucket;

    const base: S3ClientConfig = {
      region: config.region,
      forcePathStyle: config.forcePathStyle,
      // S3-compatible stores (MinIO) choke on the SDK's default checksums.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      endpoint: config.endpoint,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    };
    this.client = new S3Client(base);
    this.presignClient =
      config.publicEndpoint !== config.endpoint
        ? new S3Client({ ...base, endpoint: config.publicEndpoint })
        : this.client;
  }

  get configured(): boolean {
    return Boolean(this.bucket && this.client);
  }

  private requireClient(): S3Client {
    return this.client;
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.requireClient().send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      }),
    );
  }

  async delete(key: string): Promise<void> {
    try {
      await this.requireClient().send(
        new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
      );
    } catch (e) {
      if (isNotFound(e)) return;
      throw e;
    }
  }

  downloadUrl(key: string, expiresInSeconds: number): Promise<string> {
    this.requireClient();
    return getSignedUrl(
      this.presignClient,
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      { expiresIn: expiresInSeconds },
    );
  }
}
