# Smart TV API — Cloudflare Workers + D1 + Backblaze B2

The API and metadata database run on Cloudflare Workers and D1. Video files and thumbnails are stored in Backblaze B2 using its S3-compatible API. Supabase and Cloudflare R2 are not used.

## 1. Create cloud resources

1. Create a Cloudflare D1 database named `tv`.
2. Create a Cloudflare Worker and bind the D1 database as `DB`.
3. Create a Backblaze B2 bucket (private is recommended). Choose a region and note its S3 endpoint, e.g. `https://s3.us-west-004.backblazeb2.com`.
4. Create a Backblaze application key restricted to the bucket with read, write and delete permissions. Use its key ID and application key as the S3 access key and secret.
5. In the B2 bucket CORS settings, apply `b2-cors.json`, replacing the example frontend origin with your actual Pages URL. Allow browser `PUT`, `GET` and `HEAD` operations and expose `ETag` if required by your B2 console's CORS editor.

## 2. Configure Worker

```bash 
npm install
npx wrangler login
npx wrangler d1 create tv
```

Put the returned database ID in `wrangler.toml`. Set `B2_REGION`, `B2_ENDPOINT`, `B2_BUCKET_NAME` and `FRONTEND_ORIGIN` in `wrangler.toml` (or use Wrangler vars/secrets).

```bash
npx wrangler secret put B2_ACCESS_KEY_ID
npx wrangler secret put B2_SECRET_ACCESS_KEY
npx wrangler secret put SETUP_TOKEN
npx wrangler d1 migrations apply tv --remote
npm run deploy
```

Use a long random `SETUP_TOKEN`. The first admin is created once by POSTing `/setup` with header `x-setup-token` and JSON body `{"email":"admin@example.com","password":"use-a-long-unique-password"}`. Remove or rotate the setup token after initial setup.

## 3. Configure frontend

Copy `web/.env.example` to `web/.env` and set `VITE_API` to the deployed Worker URL. Build and deploy the `web` directory to Cloudflare Pages. Set the exact Pages origin in the Worker `FRONTEND_ORIGIN` and in the B2 bucket CORS rule.

## 4. Large video upload flow

The browser requests an upload reservation from the Worker. The Worker checks the 4 GB per-file and 10 GB total application quota in D1, starts a B2 multipart upload, and returns an upload ID. The browser sends each 50 MiB part directly to a short-lived presigned B2 URL. The Worker verifies the uploaded parts and completes the multipart upload.

The Worker never receives/proxies the 4 GB movie body. Do not route movie bytes through a Worker request body. B2 multipart uploads support resuming from the parts already present in B2.

## 5. Local development

Create `api/.dev.vars` with:

```dotenv
SETUP_TOKEN=replace-with-a-long-random-value
B2_ACCESS_KEY_ID=your-b2-key-id
B2_SECRET_ACCESS_KEY=your-b2-application-key
```

Set the bucket and endpoint variables in `wrangler.toml`. Run `npm run dev` from `api`, then `npm run dev` from `web` in another terminal.

## Important notes

- The 10 GB quota is an application quota for movie objects, not a guarantee that the B2 account's free allowance or billing will cover every use. Check current Backblaze pricing and account limits.
- Live-stream URLs are stored in D1 and do not count toward movie storage.
- B2 credentials must never be placed in the frontend `.env` file.
- The B2 bucket should remain private; the Worker creates temporary signed URLs for playback and upload.
- Verify the bucket region and S3 endpoint match exactly. A mismatch causes signature errors.
- The current API accepts MP4 and WebM uploads. The TV must support the actual codec inside the file.

Backblaze references: [S3-compatible API](https://www.backblaze.com/docs/cloud-storage-call-the-s3-compatible-api), [Create Multipart Upload](https://www.backblaze.com/apidocs/s3-create-multipart-upload), [Upload Part](https://www.backblaze.com/apidocs/s3-upload-part), [Complete Multipart Upload](https://www.backblaze.com/apidocs/s3-complete-multipart-upload).
