-- Physical rollback only. For a live rollback set the rollout to 0: saves that
-- are already split stay readable and the next full write joins them.
-- Run in a maintenance window after taking a backup, before the rollback of
-- full transport or run sync. Joining large stashes needs memory and disk.
begin;
set local lock_timeout='3s';
lock table public.ro_cloud_leases, ro_guard.ro_cloud_saves, ro_guard.ro_cloud_history,
  ro_guard.bag_packs, ro_guard.bag_sync in access exclusive mode;
do $$
begin
  if exists(select from ro_guard.bag_sync where rollout>0) then
    raise exception 'Set the pack_ids rollout to 0 before the physical rollback';
  end if;
end;
$$;

-- Join one row at a time and compare it. Revisions and times must not move.
alter table ro_guard.ro_cloud_saves disable trigger user;
do $$
declare
  original record;
  after_save jsonb;
begin
  for original in select owner_id,revision from ro_guard.ro_cloud_saves where pack_ids is not null loop
    select save into after_save from ro_guard.whole_saves where owner_id=original.owner_id;
    if after_save#>'{data,ro-survivors.account.v1,inventory}'='"packed"' then raise exception 'Stored pack_ids is incomplete'; end if;
    update ro_guard.ro_cloud_saves set pack_ids=null,run_account=after_save#>'{data,ro-survivors.account.v1}'
      where owner_id=original.owner_id;
    if (select save from ro_guard.whole_saves where owner_id=original.owner_id and revision=original.revision)
        is distinct from after_save then raise exception 'Save round trip failed'; end if;
  end loop;
  -- The original history has only whole saves, so join the other split too.
  for original in select owner_id,revision from ro_guard.ro_cloud_history where run_account is not null loop
    select save into after_save from public.ro_cloud_history
      where owner_id=original.owner_id and revision=original.revision;
    if after_save#>'{data,ro-survivors.account.v1,inventory}'='"packed"' then raise exception 'Stored pack_ids is incomplete'; end if;
    update ro_guard.ro_cloud_history set save=after_save,run_account=null,pack_ids=null
      where owner_id=original.owner_id and revision=original.revision;
  end loop;
end;
$$;
alter table ro_guard.ro_cloud_saves enable trigger user;

drop view public.ro_cloud_history, public.ro_cloud_saves, ro_guard.whole_saves;
create view public.ro_cloud_saves with (security_invoker=true) as
  select owner_id, revision, updated_at,
    case when run_account is null then save
         else jsonb_set(save,'{data,ro-survivors.account.v1}',run_account) end as save
  from ro_guard.ro_cloud_saves;
revoke all on public.ro_cloud_saves from public, anon, authenticated;
grant select on public.ro_cloud_saves to authenticated;
create trigger ro_save_full instead of insert or update or delete on public.ro_cloud_saves
  for each row execute function ro_guard.write_full_save();
do $$
begin
  if to_regrole('service_role') is not null then
    if has_table_privilege('service_role','ro_guard.ro_cloud_saves','SELECT') then
      grant select on public.ro_cloud_saves to service_role;
    end if;
  end if;
end;
$$;
drop function public.ro_cloud_read(uuid), public.ro_cloud_uploads(text), public.ro_cloud_claim(uuid,uuid),
  ro_guard.commit_progress(uuid,uuid,jsonb), ro_guard.commit_bag(ro_guard.ro_cloud_saves,jsonb),
  ro_guard.split_bag(ro_guard.ro_cloud_saves);
alter function ro_guard.commit_before_bag(uuid,uuid,jsonb) rename to commit_progress;
alter function ro_guard.claim_before_bag(uuid,uuid) set schema public;
alter function public.claim_before_bag(uuid,uuid) rename to ro_cloud_claim;
grant execute on function public.ro_cloud_claim(uuid,uuid) to authenticated;
drop trigger ro_bag_clear on ro_guard.ro_cloud_saves;
create or replace trigger ro_cloud_save_set_revision before update on ro_guard.ro_cloud_saves
  for each row execute function public.ro_cloud_save_set_revision();
alter table ro_guard.ro_cloud_saves drop constraint ro_bag_pair, drop column pack_ids;
alter table ro_guard.ro_cloud_history drop constraint ro_bag_pair, drop column pack_ids, drop column run_account;
alter table ro_guard.ro_cloud_history set schema public;
do $$
declare
  original record;
begin
  for original in select definition from ro_guard.bag_before loop execute original.definition; end loop;
end;
$$;
drop function ro_guard.join_text(jsonb,jsonb,text), ro_guard.archive_save(uuid), ro_guard.clear_bag(), ro_guard.use_bag(uuid);
drop table ro_guard.bag_before, ro_guard.bag_packs, ro_guard.bag_sync;
notify pgrst,'reload schema';
commit;
