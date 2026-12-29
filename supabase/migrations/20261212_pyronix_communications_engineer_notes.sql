-- Private engineer reference notes for the Pyronix / CSL communications guide.
-- Each signed-in account can manage only its own notes. No shared or public notes.
create table if not exists public.communications_engineer_notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  panel_key text not null,
  panel_label text not null,
  firmware text not null,
  module_key text not null,
  note_title text not null,
  note_body text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint communications_engineer_notes_title_length check (char_length(note_title) between 1 and 100),
  constraint communications_engineer_notes_body_length check (char_length(note_body) between 1 and 10000),
  constraint communications_engineer_notes_panel_length check (char_length(panel_key) between 1 and 80),
  constraint communications_engineer_notes_firmware_length check (char_length(firmware) between 1 and 100),
  constraint communications_engineer_notes_module_length check (char_length(module_key) between 1 and 120)
);

alter table public.communications_engineer_notes enable row level security;

drop policy if exists "Users can view their own communications engineer notes" on public.communications_engineer_notes;
create policy "Users can view their own communications engineer notes"
  on public.communications_engineer_notes for select to authenticated
  using (user_id = auth.uid());

drop policy if exists "Users can insert their own communications engineer notes" on public.communications_engineer_notes;
create policy "Users can insert their own communications engineer notes"
  on public.communications_engineer_notes for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists "Users can update their own communications engineer notes" on public.communications_engineer_notes;
create policy "Users can update their own communications engineer notes"
  on public.communications_engineer_notes for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists "Users can delete their own communications engineer notes" on public.communications_engineer_notes;
create policy "Users can delete their own communications engineer notes"
  on public.communications_engineer_notes for delete to authenticated
  using (user_id = auth.uid());

grant select, insert, update, delete on public.communications_engineer_notes to authenticated;

create index if not exists communications_engineer_notes_lookup_idx
  on public.communications_engineer_notes(user_id, panel_key, firmware, module_key, updated_at desc);
