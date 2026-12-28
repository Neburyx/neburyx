-- Whether a view's name is the title that was made for its investigation: such a name is withheld wherever that title is, also once a person gave the investigation another one.
-- Forward-only: one nullable column, which the previous image neither writes nor reads. An older view is marked where its investigation still has the made title.
-- Safe to run twice: the rollback script of docs/audit-storage.md takes it out of the history and leaves the column.
ALTER TABLE public.saved_views ADD COLUMN IF NOT EXISTS name_generated boolean;
UPDATE public.saved_views v SET name_generated = true FROM public.investigations i
  WHERE i.id = v.investigation_id AND v.kind = 'named' AND v.name_generated IS NULL AND i.title_source IS DISTINCT FROM 'typed' AND v.name = i.title;
