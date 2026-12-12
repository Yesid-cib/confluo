import { DeleteObjectCommand, GetObjectCommand, HeadBucketCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3'
import { Upload } from '@aws-sdk/lib-storage'
import http from 'node:http'
import https from 'node:https'
import { Readable } from 'node:stream'
import { NodeHttpHandler } from '@smithy/node-http-handler'
import { guardedLookup } from '../lib/netguard.js'
import { objectKeyFor, type ByteRange, type Quota, type RemoteObject, type StorageDriver, type UploadInput } from './types.js'

export interface S3Secret {
  endpoint?: string | null
  region: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
  forcePathStyle?: boolean
  prefix?: string
  quotaBytes?: number | null
  /** Refuse connections to internal addresses (accounts added by non-administrators). */
  guard?: boolean
}

export class S3Driver implements StorageDriver {
  private client: S3Client
  private prefix: string

  constructor(private cfg: S3Secret) {
    this.client = new S3Client({
      region: cfg.region || 'auto',
      endpoint: cfg.endpoint || undefined,
      forcePathStyle: !!cfg.forcePathStyle,
      credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
      ...(cfg.guard ? {
        requestHandler: new NodeHttpHandler({
          httpAgent: new http.Agent({ keepAlive: true, lookup: guardedLookup as any }),
          httpsAgent: new https.Agent({ keepAlive: true, lookup: guardedLookup as any }),
        }),
      } : {}),
    })
    this.prefix = (cfg.prefix ?? 'confluo').replace(/^\/+|\/+$/g, '')
  }

  private full(key: string) {
    return this.prefix ? `${this.prefix}/${key}` : key
  }

  async upload({ stream, name, mime }: UploadInput) {
    const key = objectKeyFor(name)
    await new Upload({
      client: this.client,
      params: { Bucket: this.cfg.bucket, Key: this.full(key), Body: stream, ContentType: mime },
      queueSize: 3,
      partSize: 8 * 1024 * 1024,
    }).done()
    return { key }
  }

  async download(key: string, range?: ByteRange) {
    const out = await this.client.send(new GetObjectCommand({
      Bucket: this.cfg.bucket,
      Key: this.full(key),
      Range: range ? `bytes=${range.start}-${range.end}` : undefined,
    }))
    if (!out.Body) throw new Error('Empty object body')
    return out.Body as Readable
  }

  async remove(key: string) {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.cfg.bucket, Key: this.full(key) }))
  }

  async quota(): Promise<Quota> {
    return { total: this.cfg.quotaBytes ?? null, used: null }
  }

  async list(): Promise<RemoteObject[]> {
    const out: RemoteObject[] = []
    let token: string | undefined
    do {
      const page = await this.client.send(new ListObjectsV2Command({
        Bucket: this.cfg.bucket,
        Prefix: this.prefix ? `${this.prefix}/` : undefined,
        ContinuationToken: token,
      }))
      for (const o of page.Contents ?? []) {
        if (out.length >= 100_000) return out // bounded: a huge bucket must not exhaust the server's memory
        if (!o.Key || o.Key.endsWith('/')) continue
        const key = this.prefix ? o.Key.slice(this.prefix.length + 1) : o.Key
        if (key.includes('/')) continue
        out.push({ key, name: key, size: o.Size ?? 0, modified: o.LastModified?.toISOString() })
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined
    } while (token)
    return out
  }

  async test() {
    await this.client.send(new HeadBucketCommand({ Bucket: this.cfg.bucket }))
  }
}
