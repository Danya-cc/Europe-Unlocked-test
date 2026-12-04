alter table posting.dates_screenshot_recipient
  add column last_ocr_photo_id bigint,
  add column last_ocr_png bytea,
  add constraint dates_screenshot_ocr_pair check ((last_ocr_photo_id is null) = (last_ocr_png is null));
