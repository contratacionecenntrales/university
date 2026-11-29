-- Extras para Postgres/Supabase. Las tablas las crea la app al arrancar (SQLAlchemy).
-- pgvector para memoria semántica de Jarvis (fase 3).
CREATE EXTENSION IF NOT EXISTS vector;

-- Ejecutar DESPUÉS del primer arranque de la app (cuando exista la tabla memories):
-- ALTER TABLE memories ADD COLUMN IF NOT EXISTS embedding vector(1024);
-- CREATE INDEX IF NOT EXISTS memories_embedding_idx ON memories USING hnsw (embedding vector_cosine_ops);
-- Búsqueda: SELECT content FROM memories ORDER BY embedding <=> :query_embedding LIMIT 5;
