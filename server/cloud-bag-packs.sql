-- Optional, PostgreSQL 15+. Apply last, after cloud-run-sync.sql,
-- cloud-full-transport.sql (if used), cloud-handoff.sql and guild-levels.sql.
-- A large stash is stored in packs of items that never change once written, so
-- a normal save writes only the packs that differ. No save is converted here.
-- The public save and history remain complete v1 documents. See
-- docs/cloud-bag-packs.md.
begin;
set local lock_timeout='3s';

do $$
begin
  if to_regclass('ro_guard.run_sync') is null or to_regclass('ro_guard.ro_cloud_saves') is null then
    raise exception 'Install cloud-run-sync.sql before cloud-bag-packs.sql';
  end if;
  if not exists(select from ro_guard.schema_versions where file='game-security.sql' and version>=7) then
    raise exception 'Apply game-security.sql version 7 then save-rejections.sql before pack_ids packs';
  end if;
  if to_regclass('ro_guard.bag_packs') is not null then
    raise exception 'Bag packs are already installed';
  end if;
  if exists(select from pg_publication_tables where schemaname='public' and tablename='ro_cloud_history')
      or exists(select from pg_trigger where tgrelid='public.ro_cloud_history'::regclass and not tgisinternal)
      or exists(select from pg_constraint where confrelid='public.ro_cloud_history'::regclass)
      or exists(select from pg_depend where refclassid='pg_class'::regclass
        and refobjid='public.ro_cloud_history'::regclass and classid='pg_rewrite'::regclass) then
    raise exception 'Review publications, triggers and dependent views before moving ro_cloud_history';
  end if;
end;
$$;
lock table ro_guard.ro_cloud_saves, public.ro_cloud_history in access exclusive mode;

-- Off until enabled. The rollout is a stable share of the players.
create table ro_guard.bag_sync (
  singleton boolean primary key default true check (singleton),
  rollout smallint not null default 0 check (rollout between 0 and 100)
);
insert into ro_guard.bag_sync default values;
create function ro_guard.use_bag(actor uuid) returns boolean
language sql stable strict set search_path='' as $$
  select exists(select from ro_guard.bag_sync where get_byte(uuid_send(actor),0)*100 < rollout*256)
$$;

-- items is the text between the brackets of a JSON array, exactly as jsonb
-- prints it, so whole stashes can be joined and measured without parsing.
create table ro_guard.bag_packs (
  owner_id uuid not null references auth.users(id) on delete cascade,
  id bigint generated always as identity,
  uids text[] not null check (cardinality(uids)>0),
  items text not null,
  primary key (owner_id,id)
);
alter table ro_guard.bag_packs enable row level security;
revoke all on ro_guard.bag_sync, ro_guard.bag_packs from public, anon, authenticated;
grant select on ro_guard.bag_packs to authenticated;
create policy ro_read_own_packs on ro_guard.bag_packs for select to authenticated
  using (owner_id=(select auth.uid()) and (select auth.jwt())->>'is_anonymous' is distinct from 'true');

-- A split row keeps the word "packed" where the stash was. Any reader that
-- forgets to join the packs gets a save that validation refuses, never one
-- that looks like an empty stash.
alter table ro_guard.ro_cloud_saves add column pack_ids bigint[],
  add constraint ro_bag_pair check (case when pack_ids is null
    then run_account->'inventory' is distinct from '"packed"'::jsonb
    else (run_account->'inventory'='"packed"'::jsonb) is true end) not valid;
alter table public.ro_cloud_history set schema ro_guard;
alter table ro_guard.ro_cloud_history add column run_account jsonb, add column pack_ids bigint[],
  add constraint ro_bag_pair check (case when pack_ids is null
    then run_account->'inventory' is distinct from '"packed"'::jsonb
    else (run_account->'inventory'='"packed"'::jsonb) is true end) not valid;

-- Join a split save as text. Turning a large stash into one jsonb value costs
-- hundreds of megabytes, and a page only needs the text. A missing pack leaves
-- the marker in place instead of dropping items.
create function ro_guard.join_text(save jsonb, account jsonb, items text) returns text
language sql stable parallel safe set search_path='' as $$
  select concat('{"uploadId": ',coalesce((save->'uploadId')::text,'null'),
    ', "data": {"ro-survivors.account.v1": {"inventory": ',case when items is null then '"packed"' else '[' end,items,
    case when items is not null then ']' end,
    coalesce(', '||nullif(substr((account-'inventory')::text,2),'}'),'}'),
    coalesce(', '||nullif(substr((save->'data')::text,2),'}'),'}'),
    coalesce(', '||nullif(substr((save-array['data','uploadId'])::text,2),'}'),'}'))
$$;

-- Pages read these two, including pages that know nothing about packs. The
-- column is json instead of jsonb for the reason above. All views read as the
-- caller, so row security on the tables still applies.
drop view public.ro_cloud_saves;
create view public.ro_cloud_saves with (security_invoker=true) as
  select s.owner_id, s.revision, s.updated_at,
    case when s.run_account is null then s.save::json
      when s.pack_ids is null then jsonb_set(s.save,'{data,ro-survivors.account.v1}',s.run_account)::json
      else ro_guard.join_text(s.save,s.run_account,(
        select case when count(p.id)=cardinality(s.pack_ids) then coalesce(string_agg(p.items,', ' order by b.n),'') end
          from unnest(s.pack_ids) with ordinality b(id,n)
          left join ro_guard.bag_packs p on p.owner_id=s.owner_id and p.id=b.id))::json end as save
  from ro_guard.ro_cloud_saves s;
create trigger ro_save_full instead of insert or update or delete on public.ro_cloud_saves
  for each row execute function ro_guard.write_full_save();
create view public.ro_cloud_history with (security_invoker=true) as
  select h.owner_id, h.revision, h.updated_at, h.archived_at,
    case when h.run_account is null then h.save::json
      when h.pack_ids is null then jsonb_set(h.save,'{data,ro-survivors.account.v1}',h.run_account)::json
      else ro_guard.join_text(h.save,h.run_account,(
        select case when count(p.id)=cardinality(h.pack_ids) then coalesce(string_agg(p.items,', ' order by b.n),'') end
          from unnest(h.pack_ids) with ordinality b(id,n)
          left join ro_guard.bag_packs p on p.owner_id=h.owner_id and p.id=b.id))::json end as save
  from ro_guard.ro_cloud_history h;
-- The server's own functions compare saves, so they keep a jsonb view.
create view ro_guard.whole_saves with (security_invoker=true) as
  select s.owner_id, s.revision, s.updated_at,
    case when s.run_account is null then s.save
      when s.pack_ids is null then jsonb_set(s.save,'{data,ro-survivors.account.v1}',s.run_account)
      else ro_guard.join_text(s.save,s.run_account,(
        select case when count(p.id)=cardinality(s.pack_ids) then coalesce(string_agg(p.items,', ' order by b.n),'') end
          from unnest(s.pack_ids) with ordinality b(id,n)
          left join ro_guard.bag_packs p on p.owner_id=s.owner_id and p.id=b.id))::jsonb end as save
  from ro_guard.ro_cloud_saves s;
revoke all on ro_guard.whole_saves from public, anon, authenticated;
revoke all on public.ro_cloud_saves from public, anon, authenticated;
grant select on public.ro_cloud_saves to authenticated;
revoke all on public.ro_cloud_history from public, anon, authenticated;
grant select on public.ro_cloud_history to authenticated;
do $$
begin
  if to_regrole('service_role') is not null then
    if has_table_privilege('service_role','ro_guard.ro_cloud_history','SELECT') then
      grant select on public.ro_cloud_history to service_role;
    end if;
    if has_table_privilege('service_role','ro_guard.ro_cloud_saves','SELECT') then
      grant select on public.ro_cloud_saves, ro_guard.bag_packs to service_role;
    end if;
  end if;
end;
$$;

-- Every full write already clears run_account. The packs go with it.
create function ro_guard.clear_bag() returns trigger
language plpgsql set search_path='' as $$
begin
  new.pack_ids := null;
  return new;
end;
$$;
create trigger ro_bag_clear before update on ro_guard.ro_cloud_saves
  for each row when (new.run_account is null and new.pack_ids is not null) execute function ro_guard.clear_bag();

-- Splitting a stored save changes no content, so its revision must not move.
-- Only split_bag sets this flag, for the length of one statement.
create or replace trigger ro_cloud_save_set_revision before update on ro_guard.ro_cloud_saves
  for each row when (current_setting('ro_guard.storage_only',true) is distinct from 'on')
  execute function public.ro_cloud_save_set_revision();

-- Keep a recovery point by copying the short list of packs, not the stash.
-- Then remove packs that neither the save nor any recovery point uses. The row
-- lock keeps a concurrent save from being half visible here.
create function ro_guard.archive_save(actor uuid) returns void
language plpgsql set search_path='' as $$
begin
  perform from ro_guard.ro_cloud_saves where owner_id=actor for update;
  insert into ro_guard.ro_cloud_history(owner_id,revision,updated_at,save,run_account,pack_ids)
    select owner_id,revision,updated_at,save,run_account,pack_ids from ro_guard.ro_cloud_saves where owner_id=actor
    on conflict (owner_id,revision) do nothing;
  delete from ro_guard.ro_cloud_history where owner_id=actor and revision in (
    select revision from ro_guard.ro_cloud_history where owner_id=actor
    order by archived_at desc,revision desc offset 10);
  delete from ro_guard.bag_packs p where p.owner_id=actor and not exists(
    select from (select unnest(pack_ids) as id from ro_guard.ro_cloud_saves where owner_id=actor
      union all select unnest(pack_ids) from ro_guard.ro_cloud_history where owner_id=actor) used where used.id=p.id);
end;
$$;

-- Keep the replaced definitions for the rollback. Abort on an unknown schema.
create table ro_guard.bag_before (name text primary key, definition text not null);
revoke all on ro_guard.bag_before from public, anon, authenticated;
do $$
declare
  part record;
  src text;
begin
  insert into ro_guard.bag_before values
    ('archive_progress',pg_get_functiondef('ro_guard.archive_progress(uuid)'::regprocedure));
  for part in select * from (values
    ('commit','ro_guard.ro_cloud_commit(uuid,uuid,jsonb,uuid,boolean)',$old$insert into public.ro_cloud_history (owner_id, revision, updated_at, save)
      values (actor, previous.revision, previous.updated_at, previous.save)
      on conflict (owner_id, revision) do nothing;$old$,'perform ro_guard.archive_save(actor);'),
    ('commit','ro_guard.ro_cloud_commit(uuid,uuid,jsonb,uuid,boolean)','previous public.ro_cloud_saves%rowtype;',
      'previous ro_guard.whole_saves%rowtype;'),
    ('commit','ro_guard.ro_cloud_commit(uuid,uuid,jsonb,uuid,boolean)',
      'select * into previous from public.ro_cloud_saves where owner_id = actor for update;',
      'select * into previous from ro_guard.whole_saves where owner_id = actor for update;'),
    ('commit','ro_guard.ro_cloud_commit(uuid,uuid,jsonb,uuid,boolean)',
      'update public.ro_cloud_saves set save = next_save where owner_id = actor',
      'update ro_guard.ro_cloud_saves set save = next_save, run_account = null, run_account_bytes = null where owner_id = actor'),
    ('progress','ro_guard.commit_progress(uuid,uuid,jsonb)',
      $old$(select save->'data' from public.ro_cloud_saves where owner_id=actor)$old$,
      $new$(select save->'data' from ro_guard.whole_saves where owner_id=actor)$new$),
    ('write','ro_guard.write_full_save()',$old$coalesce(new.updated_at,statement_timestamp()),new.save)
      returning owner_id,revision,updated_at,save into new;$old$,$new$coalesce(new.updated_at,statement_timestamp()),new.save)
      returning owner_id,revision,updated_at,save::json into new;$new$),
    ('write','ro_guard.write_full_save()',$old$where owner_id=old.owner_id and revision=old.revision
      returning owner_id,revision,updated_at,save into new;$old$,$new$where owner_id=old.owner_id and revision=old.revision
      returning owner_id,revision,updated_at,save::json into new;$new$),
    ('handoff','public.ro_cloud_handoff(text,uuid,uuid,uuid)',$old$insert into public.ro_cloud_history (owner_id, revision, updated_at, save)
    select owner_id, revision, updated_at, save from public.ro_cloud_saves s
    where s.owner_id = actor and not exists (
      select 1 from public.ro_cloud_history h where h.owner_id = actor and h.revision = s.revision
    )
    on conflict (owner_id, revision) do nothing;$old$,'perform ro_guard.archive_save(actor);'),
    -- An identical earlier save has identical achievements. Compare without the
    -- stash, which may be stored apart on either side.
    ('expedition','ro_guard.guild_expedition_xp()',$old$public.ro_cloud_history where owner_id=new.owner_id and save->'data'=new.save->'data'$old$,
      $new$ro_guard.ro_cloud_history where owner_id=new.owner_id and (save->'data')-'ro-survivors.account.v1'=(new.save->'data')-'ro-survivors.account.v1'$new$)
  ) v(name,signature,old_text,new_text) loop
    if to_regprocedure(part.signature) is null then continue; end if;
    src := pg_get_functiondef(to_regprocedure(part.signature));
    if (length(src)-length(replace(src,part.old_text,'')))<>length(part.old_text) then
      raise exception 'Unexpected definition of %',part.signature;
    end if;
    insert into ro_guard.bag_before values(part.name,src) on conflict do nothing;
    execute replace(src,part.old_text,part.new_text);
  end loop;
end;
$$;

create or replace function ro_guard.archive_progress(actor uuid) returns void
language plpgsql set search_path='' as $$
begin
  if not exists(select from ro_guard.ro_cloud_history where owner_id=actor
      and archived_at>clock_timestamp()-interval '5 minutes') then
    perform ro_guard.archive_save(actor);
  end if;
end;
$$;

-- Divide the stored stash. The caller holds the row lock. Returns null when
-- the stash is small or has anything a pack could not give back exactly.
create function ro_guard.split_bag(prev ro_guard.ro_cloud_saves) returns bigint[]
language plpgsql set search_path='' as $$
declare
  account jsonb := coalesce(prev.run_account,prev.save#>'{data,ro-survivors.account.v1}');
  stash jsonb := account->'inventory';
  rest jsonb := prev.save#-'{data,ro-survivors.account.v1}';
  total integer;
  ids bigint[];
begin
  if jsonb_typeof(account) is distinct from 'object' or jsonb_typeof(stash) is distinct from 'array' then return null; end if;
  total := jsonb_array_length(stash);
  if total<300 then return null; end if;
  if (select count(distinct g->>'uid') from jsonb_array_elements(stash) g
      where jsonb_typeof(g)='object' and jsonb_typeof(g->'uid')='string')<>total then return null; end if;
  with made as (
    insert into ro_guard.bag_packs(owner_id,uids,items)
      select prev.owner_id,array_agg(g->>'uid' order by o),string_agg(g::text,', ' order by o)
      from jsonb_array_elements(stash) with ordinality t(g,o) group by (o-1)/100 order by (o-1)/100
      returning id
  ) select array_agg(id order by id) into ids from made;
  if (select '['||string_agg(p.items,', ' order by b.n)||']' from unnest(ids) with ordinality b(id,n)
      join ro_guard.bag_packs p on p.owner_id=prev.owner_id and p.id=b.id) is distinct from stash::text
      or (rest-'data') is distinct from (prev.save-'data')
      or rest->'data' is distinct from (prev.save->'data')-'ro-survivors.account.v1' then
    raise exception 'Bag round trip failed';
  end if;
  perform set_config('ro_guard.storage_only','on',true);
  update ro_guard.ro_cloud_saves set save=rest,run_account=jsonb_set(account,'{inventory}','"packed"'),pack_ids=ids,
    run_account_bytes=coalesce(prev.run_account_bytes,octet_length(prev.save::text)-octet_length(rest::text))
    where owner_id=prev.owner_id and revision=prev.revision;
  perform set_config('ro_guard.storage_only','',true);
  return ids;
end;
$$;

-- One ordinary save. packs lists the stash in order. A number keeps a stored
-- pack, {"id":n,"drop":[...]} keeps it without those positions, and an array
-- holds the items of a new one. Anything uncertain asks for the full save,
-- which goes through the original writer with its checks and records.
create function ro_guard.commit_bag(prev ro_guard.ro_cloud_saves, payload jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  full_save constant jsonb := '{"full":true}';
  acct constant text[] := '{data,ro-survivors.account.v1}';
  actor uuid := prev.owner_id;
  body jsonb := payload->'body';
  doc jsonb := body->'data';
  account jsonb := payload->'account';
  packs jsonb := payload->'packs';
  small jsonb;
  fresh jsonb;
  removed jsonb;
  few boolean;
  problem text;
  used bigint[];
  new_uids text[];
  ids bigint[] := '{}';
  entry jsonb;
  made bigint;
  total integer;
  size bigint;
  head jsonb;
begin
  if jsonb_typeof(doc) is distinct from 'object' or doc ? 'ro-survivors.account.v1'
      or jsonb_typeof(doc->'ro-survivors.characters.v1') is distinct from 'array'
      or jsonb_typeof(body->'uploadId') is distinct from 'string'
      or jsonb_typeof(body->'exportedAt') is distinct from 'string'
      or jsonb_typeof(account) is distinct from 'object' or account ? 'inventory'
      or jsonb_typeof(packs) is distinct from 'array' or jsonb_typeof(payload->'count') is distinct from 'number'
      or (body-array['data','uploadId','exportedAt']) is distinct from (prev.save-array['data','uploadId','exportedAt'])
    then return full_save; end if;
  if jsonb_array_length(packs)>4000 or exists(select from jsonb_array_elements(doc->'ro-survivors.characters.v1') c
      where c ?| array['inventory','kafra','dust','cards','materials','jewels','unlocks'] or (c->>'level')::numeric>99)
    then return full_save; end if;
  if exists(select from jsonb_array_elements(packs) e where not case jsonb_typeof(e)
      when 'number' then e::text ~ '^[1-9][0-9]{0,17}$'
      when 'array' then jsonb_array_length(e) between 1 and 200
      when 'object' then jsonb_typeof(e->'id')='number' and e->>'id' ~ '^[1-9][0-9]{0,17}$'
        and jsonb_typeof(e->'drop')='array' and jsonb_array_length(e->'drop') between 1 and 200
        and not exists(select from jsonb_array_elements(e->'drop') d where d::text !~ '^[0-9]{1,3}$')
      else false end is true) then return full_save; end if;

  -- Kept packs must belong to the acknowledged save, each at most once.
  select array_agg(case jsonb_typeof(e) when 'number' then e::text else e->>'id' end::bigint) into used
    from jsonb_array_elements(packs) e where jsonb_typeof(e)<>'array';
  used := coalesce(used,'{}');
  if not used <@ prev.pack_ids or (select count(distinct u)<>cardinality(used) from unnest(used) u)
      or exists(select from jsonb_array_elements(packs) e
        join ro_guard.bag_packs p on p.owner_id=actor and p.id=(e->>'id')::bigint
        where jsonb_typeof(e)='object' and (jsonb_array_length(e->'drop')>=cardinality(p.uids)
          or exists(select from jsonb_array_elements_text(e->'drop') d where d::integer>=cardinality(p.uids))
          or (select count(distinct d) from jsonb_array_elements(e->'drop') d)<>jsonb_array_length(e->'drop')))
    then return full_save; end if;

  select coalesce(jsonb_agg(g order by n,o),'[]') into fresh from jsonb_array_elements(packs) with ordinality e(v,n)
    cross join lateral jsonb_array_elements(case when jsonb_typeof(v)='array' then v else '[]' end) with ordinality i(g,o);
  if jsonb_array_length(fresh)>2000 or exists(select from jsonb_array_elements(fresh) g
      where (jsonb_typeof(g)='object' and jsonb_typeof(g->'uid')='string') is not true) then return full_save; end if;
  select coalesce(array_agg(g->>'uid'),'{}') into new_uids from jsonb_array_elements(fresh) g;
  if (select count(distinct u)<>cardinality(new_uids) from unnest(new_uids) u)
      -- An item may leave one place and return in another, but never be in two.
      or exists(select from ro_guard.bag_packs p cross join lateral unnest(p.uids) with ordinality i(u,o)
        where p.owner_id=actor and p.id=any(used) and u=any(new_uids) and not exists(
          select from jsonb_array_elements(packs) e
          where jsonb_typeof(e)='object' and (e->>'id')::bigint=p.id and e->'drop' @> to_jsonb(o-1)))
    then return full_save; end if;

  small := jsonb_set(body,acct,account||jsonb_build_object('inventory',fresh));
  -- What left the stash. In a large sale skip the plain items, which could
  -- offset a gain only by their id. That can only make the audit stricter.
  select sum(cardinality(uids))+jsonb_array_length(fresh)-(payload->>'count')::numeric<=500 into few
    from ro_guard.bag_packs where owner_id=actor and id=any(prev.pack_ids);
  select coalesce(jsonb_agg(g),'[]') into removed from (
    select g from ro_guard.bag_packs p cross join lateral jsonb_array_elements(('['||p.items||']')::jsonb) g
      where p.owner_id=actor and p.id=any(prev.pack_ids) and not p.id=any(used)
    union all
    select g from jsonb_array_elements(packs) e join ro_guard.bag_packs p on p.owner_id=actor and p.id=(e->>'id')::bigint
      cross join lateral jsonb_array_elements(('['||p.items||']')::jsonb) with ordinality i(g,o)
      where jsonb_typeof(e)='object' and e->'drop' @> to_jsonb(o-1)
  ) gone where few or g->>'uid'=any(new_uids) or coalesce(g->>'refine','0')<>'0' or coalesce(g->>'quality','0') not in ('0','1','2','3')
    or g->'cards' @? '$[*] ? (@ != null)';
  begin
    perform ro_guard.check_backup_shape(small);
  exception when sqlstate 'PT422' or data_exception then return full_save;
  end;
  -- The unchanged packs would cancel out, so audit only the two differences.
  begin
    perform ro_guard.audit_assets(actor,small->'data',(prev.save->'data')||jsonb_build_object('ro-survivors.account.v1',
      prev.run_account||jsonb_build_object('inventory',removed)),false);
  exception when sqlstate 'PT422' or data_exception then
    -- A fast gain is recorded and accepted, as in a full save. Other
    -- findings need the complete stash to describe the item.
    if sqlerrm is distinct from 'Unexpected asset gain' then return full_save; end if;
    problem := sqlerrm;
  end;

  if doc=prev.save->'data' and account=prev.run_account-'inventory' and packs=to_jsonb(prev.pack_ids) then
    return jsonb_build_object('revision',prev.revision,'updated_at',prev.updated_at,'packs',prev.pack_ids);
  end if;
  if problem is not null then perform ro_guard.record_save_event(actor,'sync',problem,small,'warning'); end if;
  perform ro_guard.archive_progress(actor);
  for entry in select value from jsonb_array_elements(packs) loop
    if jsonb_typeof(entry)='number' then ids := ids||entry::text::bigint; continue; end if;
    if jsonb_typeof(entry)='array' then
      insert into ro_guard.bag_packs(owner_id,uids,items)
        select actor,array_agg(g->>'uid' order by o),string_agg(g::text,', ' order by o)
        from jsonb_array_elements(entry) with ordinality i(g,o) returning id into made;
    else
      insert into ro_guard.bag_packs(owner_id,uids,items)
        select actor,array_agg(g->>'uid' order by o),string_agg(g::text,', ' order by o)
        from ro_guard.bag_packs p cross join lateral jsonb_array_elements(('['||p.items||']')::jsonb) with ordinality i(g,o)
        where p.owner_id=actor and p.id=(entry->>'id')::bigint and not entry->'drop' @> to_jsonb(o-1)
        returning id into made;
    end if;
    ids := ids||made;
  end loop;
  -- The size and item count of the complete save, without building it.
  select coalesce(sum(cardinality(p.uids)),0), coalesce(sum(octet_length(p.items)),0)+2*greatest(count(*)-1,0)
    into total,size from ro_guard.bag_packs p where p.owner_id=actor and p.id=any(ids);
  size := size+octet_length(jsonb_set(body,acct,account||'{"inventory":[]}')::text)-octet_length(body::text);
  if to_jsonb(total)<>payload->'count' or octet_length(body::text)+size>16777216 then
    -- Undo the packs and the recovery point as well.
    raise sqlstate 'RO001';
  end if;
  update ro_guard.ro_cloud_saves set save=body,run_account=account||'{"inventory":"packed"}',run_account_bytes=size,pack_ids=ids
    where owner_id=actor returning jsonb_build_object('revision',revision,'updated_at',updated_at,'packs',pack_ids) into head;
  return head;
exception when sqlstate 'RO001' then return full_save;
end;
$$;

-- The existing writer stays as it is and handles every other upload.
alter function ro_guard.commit_progress(uuid,uuid,jsonb) rename to commit_before_bag;
create function ro_guard.commit_progress(token uuid, base_revision uuid, payload jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare
  actor uuid := public.ro_cloud_actor();
  prev ro_guard.ro_cloud_saves%rowtype;
  ids bigint[];
begin
  if payload->>'format' is distinct from 'ro-survivors-bag-v1' then
    return ro_guard.commit_before_bag(token,base_revision,payload);
  end if;
  perform 1 from public.ro_cloud_leases where owner_id=actor
    and session_id=(auth.jwt()->>'session_id')::uuid and lease_id=token
    and expires_at>clock_timestamp() for update;
  if not found then return '{"locked":true}'; end if;
  select * into prev from ro_guard.ro_cloud_saves where owner_id=actor for update;
  if not found or prev.revision is distinct from base_revision then return '{"conflict":true}'; end if;
  if not ro_guard.use_bag(actor) then return '{"full":true}'; end if;
  -- Ask for the packs of the acknowledged save. Safe to repeat: the content
  -- and the revision do not change, and a small stash simply has none.
  if payload->'split'='true'::jsonb then
    ids := coalesce(prev.pack_ids,ro_guard.split_bag(prev));
    return jsonb_build_object('revision',prev.revision,'updated_at',prev.updated_at,'packs',(
      select jsonb_agg(jsonb_build_array(p.id,cardinality(p.uids)) order by b.n)
        from unnest(ids) with ordinality b(id,n) join ro_guard.bag_packs p on p.owner_id=actor and p.id=b.id));
  end if;
  if prev.pack_ids is null then return '{"full":true}'; end if;
  return ro_guard.commit_bag(prev,payload);
end;
$$;

alter function public.ro_cloud_claim(uuid,uuid) rename to claim_before_bag;
alter function public.claim_before_bag(uuid,uuid) set schema ro_guard;
create function public.ro_cloud_claim(p_device uuid,p_previous uuid default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  result jsonb := ro_guard.claim_before_bag(p_device,p_previous);
begin
  if result ? 'lease_id' and ro_guard.use_bag(public.ro_cloud_actor()) then
    return result||'{"bag_sync":1}'::jsonb;
  end if;
  return result;
end;
$$;

-- Read a save, or a recovery point, without building one large document. The
-- stash comes as its own list and the reader puts it back.
create function public.ro_cloud_read(p_revision uuid default null) returns json
language plpgsql stable security definer set search_path='' as $$
declare
  actor uuid := public.ro_cloud_actor();
  row record;
  bag json;
begin
  if p_revision is null then
    select revision,updated_at,save,run_account,s.pack_ids into row from ro_guard.ro_cloud_saves s where owner_id=actor;
  else
    select revision,updated_at,save,run_account,h.pack_ids into row from ro_guard.ro_cloud_history h
      where owner_id=actor and revision=p_revision;
  end if;
  if not found then return null; end if;
  if row.pack_ids is not null then
    select case when count(p.id)=cardinality(row.pack_ids)
        then ('['||coalesce(string_agg(p.items,', ' order by b.n),'')||']')::json end into bag
      from unnest(row.pack_ids) with ordinality b(id,n)
      left join ro_guard.bag_packs p on p.owner_id=actor and p.id=b.id;
    if bag is null then raise exception 'Stored bag is incomplete'; end if;
  end if;
  return json_build_object('revision',row.revision,'updated_at',row.updated_at,
    'save',case when row.run_account is null then row.save
      else jsonb_set(row.save,'{data,ro-survivors.account.v1}',row.run_account) end,'bag',bag);
end;
$$;
-- Find an uncertain upload among the recovery points without joining them.
create function public.ro_cloud_uploads(p_upload text) returns setof uuid
language sql stable security definer set search_path='' as $$
  select revision from ro_guard.ro_cloud_history where owner_id=public.ro_cloud_actor() and save->>'uploadId'=p_upload
$$;

revoke all on function ro_guard.join_text(jsonb,jsonb,text) from public, anon;
grant execute on function ro_guard.join_text(jsonb,jsonb,text) to authenticated;
do $$
begin
  if to_regrole('service_role') is not null then
    grant execute on function ro_guard.join_text(jsonb,jsonb,text) to service_role;
  end if;
end;
$$;
revoke all on function ro_guard.use_bag(uuid), ro_guard.clear_bag(), ro_guard.archive_save(uuid),
  ro_guard.archive_progress(uuid), ro_guard.split_bag(ro_guard.ro_cloud_saves),
  ro_guard.commit_bag(ro_guard.ro_cloud_saves,jsonb), ro_guard.commit_progress(uuid,uuid,jsonb),
  ro_guard.commit_before_bag(uuid,uuid,jsonb), ro_guard.claim_before_bag(uuid,uuid),
  public.ro_cloud_claim(uuid,uuid), public.ro_cloud_read(uuid), public.ro_cloud_uploads(text)
  from public, anon, authenticated;
grant execute on function public.ro_cloud_claim(uuid,uuid), public.ro_cloud_read(uuid),
  public.ro_cloud_uploads(text) to authenticated;
notify pgrst,'reload schema';
commit;
