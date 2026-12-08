-- ============================================================================
-- GameLauncher — Migration 005: Cotas Rígidas de Cloud Saves & Limpeza Segura
-- 1) Limita tamanho máximo por arquivo a 10 MB nos buckets de saves
-- 2) Reduz default de max_save_backups_per_game para 2 snapshots por jogo
-- 3) Remove snapshots antigos excedentes (> 2 por pasta/jogo/usuário)
-- ============================================================================

-- Atualiza limite padrão de snapshots por jogo
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'user_settings' AND column_name = 'max_save_backups_per_game'
  ) THEN
    ALTER TABLE public.user_settings ALTER COLUMN max_save_backups_per_game SET DEFAULT 2;
    UPDATE public.user_settings SET max_save_backups_per_game = 2 WHERE max_save_backups_per_game > 2;
  END IF;
END $$;

-- Aplica limite de 10 MB por arquivo nos buckets de saves no Supabase Storage
UPDATE storage.buckets
SET file_size_limit = 10485760
WHERE id IN ('game-saves', 'cloud-saves', 'saves');

-- Limpeza segura: mantém apenas os 2 snapshots mais recentes por (bucket_id, owner, prefixo do jogo)
WITH ranked_saves AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY bucket_id, owner, split_part(name, '/', 1), split_part(name, '/', 2)
      ORDER BY created_at DESC
    ) AS rn
  FROM storage.objects
  WHERE bucket_id IN ('game-saves', 'cloud-saves', 'saves')
)
DELETE FROM storage.objects
WHERE id IN (SELECT id FROM ranked_saves WHERE rn > 2);
