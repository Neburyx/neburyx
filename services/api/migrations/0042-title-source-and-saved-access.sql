-- Whether a title was made by the application or typed by a person, and what its owner could see when a draft or a named view was saved.
-- Forward-only: two nullable columns with no backfill. An older row has neither, and the previous image neither writes nor reads them.
ALTER TABLE public.investigations ADD COLUMN title_source text CHECK (title_source IN ('generated', 'typed'));
ALTER TABLE public.saved_views ADD COLUMN saved_access jsonb CHECK (saved_access IS NULL OR jsonb_typeof(saved_access) = 'object');
