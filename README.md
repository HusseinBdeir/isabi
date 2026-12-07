# ISABI Systems Edge Platform & Release Host

Cloudflare Pages, Edge Functions, D1 ledger, R2 seed storage, and release pipeline for ISABI Command Center (`/app/`).

- **Live URL:** https://isabisystems.com/app/
- **Stack:** Cloudflare Pages Functions, D1 (`isabi-ledger`), R2 (`isabi-vault`), Python release automation
- **Sync App:** `python build/sync_app.py`
- **Deploy:** `python build/deploy_cloudflare.py --pages-only`
