FROM python:3.12-slim

WORKDIR /app

COPY server.py ./server.py
COPY public ./public

ENV HOST=0.0.0.0
ENV PORT=8080
ENV DATA_DIR=/data

RUN mkdir -p /data

EXPOSE 8080

CMD ["python3", "server.py"]
