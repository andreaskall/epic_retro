# Deployment options

Any host that runs a long-lived Python process with WebSockets works. Note that `/master` has no password, so avoid exposing the game publicly for longer than the event. Set these environment variables:

- `PUBLIC_URL`: the public address, so the QR code on the big screen points to the right place.
- `FLASK_ENV=production`

The game keeps its state in memory and in `DATA_DIR`. Run a **single instance** (no horizontal scaling).

## Railway.app
1. Push the code to GitHub and create a project from the repo.
2. Start command: `python server.py`; Railway provides `PORT`.

## Render.com
1. Create a new Web Service from the repo.
2. Build command: `pip install -r requirements.txt`. Start command: `python server.py`.

## Docker / Azure Container Apps / Web App for Containers
```bash
docker build -t iron-keys .
docker run -p 5000:5000 -e PUBLIC_URL=https://keys.example.com iron-keys
```
Mount a volume on `/app/data` to keep the Hall of Champions between restarts.

## Heroku
`Procfile` already contains `web: python server.py`.
