# Deployment options

Any host that runs a long-lived Python process with WebSockets works. Set these environment variables:

- `MASTER_KEY`: the password for `/master?key=…`. Without it a random key is generated and you have to find it in the server log.
- `PUBLIC_URL` (optional): the public address for the QR code on the big screen. `https://` is added if you leave it out. Without it, the address is taken from the proxy headers.
- `FLASK_ENV=production`

The game keeps its state in memory and in `DATA_DIR`. Run a **single instance** (no horizontal scaling).

## Railway.app
1. Push the code to GitHub and create a project from the repo.
2. Start command: `python server.py`; Railway provides `PORT`.
3. Under **Variables**, add `MASTER_KEY` (and `PUBLIC_URL` with your Railway domain), then open `https://<domain>/master?key=<MASTER_KEY>`.
4. Optional: add `PRIVATE_SNIPPETS_B64` with the output of `python tools/encode_pack.py snippets/private/mower-g5.json`. The git-ignored `snippets/private/` folder is not deployed. After the redeploy, the deploy log shows `Snippet packs: …`.

## Render.com
1. Create a new Web Service from the repo.
2. Build command: `pip install -r requirements.txt`. Start command: `python server.py`.

## Docker / Azure Container Apps / Web App for Containers
```bash
docker build -t iron-keys .
docker run -p 5000:5000 -e MASTER_KEY=secret -e PUBLIC_URL=https://keys.example.com iron-keys
```
Mount a volume on `/app/data` to keep the Hall of Champions between restarts.

## Heroku
`Procfile` already contains `web: python server.py`.
