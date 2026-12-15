-- A new test project has no manually created production polling job.
-- Register the test schedule atomically, keeping external requests disabled.
do $$
declare job_id bigint;
begin
  job_id := cron.schedule('dates-moscow-source-previews','30 seconds',
    'select posting.request_dates_preview(''https://glhdadrnivtjmtpyahem.supabase.co'')');
  perform cron.alter_job(job_id, active := false);
end $$;
