# Smart TV Streaming App — Backblaze B2 edition

This archive has been changed from Cloudflare R2 storage to **Backblaze B2**.

## Final architecture

- **Cloudflare Pages:** hosts the React + Vite TV website.
- **Cloudflare Workers:** API, login, authorization, upload coordination and signed URL generation.
- **Cloudflare D1:** stores accounts, movie metadata, live-stream URLs, watch progress and upload reservations.
- **Backblaze B2:** stores movie files and thumbnails using its S3-compatible API.

There is no Supabase dependency and no Cloudflare R2 binding.

## Storage behavior

- Maximum movie file: 4,000,000,000 bytes (4 GB decimal).
- Maximum total movie files: 10,000,000,000 bytes (10 GB decimal).
- Browser uploads 50 MiB chunks directly to short-lived presigned Backblaze B2 multipart URLs.
- The Worker does not proxy multi-gigabyte video request bodies.
- D1 reserves storage before an upload starts, so simultaneous reservations are accounted for.
- Live-stream URLs are stored in D1 and do not consume the movie-file quota.
- Playback uses a temporary signed B2 GET URL.

## Setup order

1. Create a private Backblaze B2 bucket and an application key with read/write/delete access limited to that bucket.
2. Set the B2 region, S3 endpoint and bucket name in `api/wrangler.toml`.
3. Create a Cloudflare D1 database and put its ID in `api/wrangler.toml`.
4. Configure the bucket CORS rules using `api/b2-cors.json` (replace the example Pages origin).
5. Follow `api/README.md` to install, migrate, set Worker secrets and deploy the API.
6. Follow `web/README.md` to configure `VITE_API`, build and deploy the frontend to Pages.
7. Call the one-time `/setup` endpoint with `SETUP_TOKEN` to create the first administrator.
8. Sign in, add a live-stream URL, and test an upload and playback using a small file before attempting a 4 GB upload.

## Files to configure

- `api/wrangler.toml`: D1 ID, B2 region, B2 endpoint, bucket name and frontend origin.
- Worker secrets: `B2_ACCESS_KEY_ID`, `B2_SECRET_ACCESS_KEY`, `SETUP_TOKEN`.
- `web/.env`: `VITE_API` only.
- `api/b2-cors.json`: exact local and production website origins.

## Validation status

The Worker JavaScript passes `node --check` and the included static integration checks. A live Backblaze upload, signed playback request, bucket CORS preflight and production deployment cannot be verified until you configure your own B2 bucket credentials, D1 database and Cloudflare project. Do not treat the project as deployed until those real-service tests pass.
