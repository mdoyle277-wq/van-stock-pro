-- Add editable captions to private intruder reference and stock photographs.
alter table public.intruder_stock_item_photos
  add column if not exists caption text not null default '';
