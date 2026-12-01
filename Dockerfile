FROM python:3.13-slim
WORKDIR /app
COPY server.py admin.py lottery_data.py wechat_auth.py wechat_jssdk.py ./
COPY public/ ./public/
CMD ["sh", "-ec", "exec python3 -B -u server.py --production --listen 0.0.0.0 --port \"${PORT:-8080}\" --db \"${RAILWAY_VOLUME_MOUNT_PATH:?Attach a persistent volume at /data}/activity.sqlite3\""]
