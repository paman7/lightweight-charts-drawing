-- Run in Supabase SQL Editor.
create table if not exists public.drawings (
  user_id uuid not null references auth.users(id) on delete cascade,
  symbol text not null,
  payload jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, symbol)
);

alter table public.drawings enable row level security;

create policy "Users can read their own drawings"
  on public.drawings for select
  using (auth.uid() = user_id);

create policy "Users can insert their own drawings"
  on public.drawings for insert
  with check (auth.uid() = user_id);

create policy "Users can update their own drawings"
  on public.drawings for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "Users can delete their own drawings"
  on public.drawings for delete
  using (auth.uid() = user_id);

create index if not exists drawings_updated_at_idx on public.drawings (updated_at desc);
