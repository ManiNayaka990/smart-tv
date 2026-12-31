#!/usr/bin/env bash
set -euo pipefail

# Static checks that can run without live Cloudflare/B2 credentials.
node --check src/index.js
node -e "const fs=require('fs'); const t=fs.readFileSync('wrangler.toml','utf8'); if(!t.includes('B2_BUCKET_NAME') || t.includes('r2_buckets') || t.includes('R2_')) process.exit(1); console.log('Worker config: Backblaze B2 configured, no R2 binding')"
node -e "const fs=require('fs'); const s=fs.readFileSync('src/index.js','utf8'); for (const x of ['B2_ACCESS_KEY_ID','B2_SECRET_ACCESS_KEY','B2_ENDPOINT','B2_BUCKET_NAME','/api/admin/uploads/:id/parts/:n','/api/admin/uploads/:id/complete']) if(!s.includes(x)) throw new Error('Missing '+x); if(s.includes('c.env.MOVIES') || s.includes('c.env.THUMBS') || s.includes('R2_ACCESS_KEY_ID')) throw new Error('R2 code remains'); console.log('B2 upload/playback integration references: OK')"
echo 'Static checks passed. Live B2 multipart upload requires configured credentials and a real B2 bucket.'
