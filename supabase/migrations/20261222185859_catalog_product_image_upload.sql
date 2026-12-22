-- Fotos públicas de catálogo; escrita exclusiva de administradores.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('product-images', 'product-images', true, 5242880, array['image/jpeg','image/png','image/webp','image/gif']);
create policy "Catalog images admin upload" on storage.objects for insert to authenticated
with check (bucket_id = 'product-images' and (select public.is_admin()));
