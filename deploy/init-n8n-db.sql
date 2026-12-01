-- Base de datos propia para n8n en el mismo servidor de PostgreSQL
SELECT 'CREATE DATABASE n8n OWNER agency' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'n8n')\gexec
