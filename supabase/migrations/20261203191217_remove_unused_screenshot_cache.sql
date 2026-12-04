do $$
begin
  lock table posting.dates_screenshot_recipient in access exclusive mode;
  if exists (
    select 1 from posting.dates_screenshot_recipient
    where last_ocr_png is not null or last_ocr_photo_id is not null
  ) then
    raise exception 'The screenshot cache still contains data';
  end if;

  alter table posting.dates_screenshot_recipient
    drop column last_ocr_png,
    drop column last_ocr_photo_id;
end;
$$;
