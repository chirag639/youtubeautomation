# For a VPS (e.g. Oracle Cloud Always-Free VM):  docker build -t yt-office . && docker run -d -p 3000:3000 -v $(pwd)/data:/app/data -v $(pwd)/music:/app/music --restart unless-stopped yt-office
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg python3 python3-pip fonts-noto-core fonts-dejavu-core fontconfig ca-certificates \
 && pip3 install --break-system-packages edge-tts && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY . .
ENV PORT=3000
EXPOSE 3000
CMD ["node", "server.js"]
