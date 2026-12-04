# Secure PDF Share

View-only PDF sharing on Netlify. You upload a PDF in your browser, and it is converted to page images and stored in Netlify Blobs. Viewers only ever receive watermarked page images, never the PDF.

## Deploy
1. Push this folder to a GitHub repo (keep `package.json`, `netlify.toml`, `public/`, `netlify/` at the repo root).
2. Netlify: Add new site > Import from Git > pick the repo. Build command: empty. Publish directory: `public` (already set in netlify.toml).
3. Site settings > Environment variables: add `ADMIN_PASSWORD` (long and random). Redeploy.
4. Open your site, enter the password, upload a PDF, copy the `/v/...` link.

## What it does and does not do
- No PDF file or file URL reaches the viewer. Pages are fetched with a 30 minute session token and drawn to canvas.
- Every page is stamped with the viewer's name or email and the time, so leaked screenshots can be traced.
- Links can expire and can be deleted from the admin list. The viewers list shows who opened each link.
- Print, save, copy and common screenshot shortcuts are blocked, and the page blurs when the window loses focus.
- Nothing in a browser can truly stop screenshots or a phone camera. The watermark is the deterrent.
- Viewer names are self-entered and not verified. For verified identity you would need email login.
