# GharMitra Security Checklist

## Hardening Applied in Code
- **Strict HTTP Security Headers** (`CSP`, `HSTS`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `COOP`).
- **Rate Limiting** (per-IP sliding window across `/api/*`, stricter limits on `/api/chat`, `/api/auth/*`, and `/api/upload`).
- **Request Body Limits** (`256 KB` JSON default, `8 MB` for `/api/upload`).
- **Strict Upload Validation** (image MIME allowlist + magic-byte signature verification for JPEG, PNG, GIF, WebP).
- **CSRF / Origin Check** on state-changing API requests (`POST`, `PATCH`, `DELETE`).
- **Private Admin Guard on `/api/mcp/*`**: requires `x-admin-key` matching `ADMIN_API_KEY` when running in production (`NODE_ENV=production` or `ADMIN_API_KEY` set) so external users can never access or modify MCP integrations.
- **Secret Isolation**: `.env`, `data/mcp_servers.json`, and `data/requests.json` are excluded via `.gitignore`.
- **Safe Error Handling**: internal stack traces are logged server-side, never returned to clients.

## Required Manual Steps Before Public Production
1. **Rotate keys shared in chat**:
   - Rotate your **NVIDIA NIM API key** in NVIDIA Build dashboard.
   - Regenerate your **OttoKit MCP Server URL** if this repository/environment is ever shared publicly.
2. **Set Environment Variables in Vercel** (never commit `.env`):
   - `NVIDIA_API_KEY`
   - `NVIDIA_MODEL` (`qwen/qwen4-35b-a3b`)
   - `SUPABASE_URL`
   - `SUPABASE_PUBLISHABLE_KEY`
   - `ADMIN_API_KEY` (strong random 32+ char secret)
   - `OTTOKIT_WEBHOOK_URL` (optional)
3. **Tighten Supabase RLS Policies** once Supabase Auth sign-in is required for users (scope `service_requests`, `conversations`, `chat_messages`, and `providers` writes to `auth.uid()`).
