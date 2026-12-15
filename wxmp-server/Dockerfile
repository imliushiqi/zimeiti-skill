FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY wxmp_server.py draft_cover.py ./
RUN useradd -r -u 10001 wxpush
USER wxpush
EXPOSE 8787
# Container lifecycle is managed by Compose; no home-directory control socket needed.
CMD ["gunicorn", "--no-control-socket", "-w", "1", "-b", "0.0.0.0:8787", "wxmp_server:app"]
