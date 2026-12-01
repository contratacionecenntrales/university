FROM python:3.12-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
COPY requirements.txt .
# Certificado extra opcional (solo redes con proxy corporativo; no se guarda en la imagen)
RUN --mount=type=secret,id=extra_ca,required=false sh -c 'if [ -s /run/secrets/extra_ca ]; then export PIP_CERT=/run/secrets/extra_ca; fi; pip install --no-cache-dir -r requirements.txt'
COPY agency ./agency
COPY config ./config
COPY modules ./modules
RUN useradd -m app && mkdir -p /app/data && chown -R app /app
USER app
EXPOSE 8000
CMD ["uvicorn", "agency.api.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers"]
