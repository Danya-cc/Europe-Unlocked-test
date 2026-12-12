-- Use the existing private ticket and destination. Preserve the existing job identity.
do $$
declare job_id bigint;
begin
  select jobid into strict job_id from cron.job
  where jobname = 'dates-moscow-source-previews' and command like '%request_dates_preview(%';
  perform cron.alter_job(job_id, schedule := '30 seconds', active := true);
end $$;
