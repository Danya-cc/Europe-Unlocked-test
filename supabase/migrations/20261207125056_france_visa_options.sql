create table booking_intake.france_visa_options (
  id smallint primary key,
  category text not null,
  vfs_name text not null,
  button_label text not null,
  centres text[] not null,
  unique (category, vfs_name),
  unique (category, button_label)
);
alter table booking_intake.france_visa_options enable row level security;
revoke all on booking_intake.france_visa_options from public, anon, authenticated;

-- Source: docs/booking/vfs-france-centres.csv. Special centres are catalogued
-- separately from the 18 municipal centres offered by the Telegram intake.
with coverage(scope, centres) as (values
  ('capitals', array['moscow', 'spb']::text[]),
  ('municipal', array['moscow', 'spb', 'ekb', 'vladivostok', 'irkutsk', 'kazan', 'kaliningrad', 'krasnodar', 'krasnoyarsk', 'nizhny_novgorod', 'novosibirsk', 'omsk', 'perm', 'rostov_on_don', 'samara', 'saratov', 'ufa', 'khabarovsk']::text[]),
  ('moscow_only', array['moscow']::text[]),
  ('all_centres', array['moscow', 'spb', 'ekb', 'vladivostok', 'irkutsk', 'kazan', 'kaliningrad', 'krasnodar', 'krasnoyarsk', 'nizhny_novgorod', 'novosibirsk', 'omsk', 'perm', 'rostov_on_don', 'samara', 'saratov', 'ufa', 'khabarovsk', 'mbs', 'embassy']::text[])
), options(id, category, vfs_name, button_label, scope) as (values
  (1, 'Краткосрочная виза', 'PRIME TIME (66 euros ) Short Stay All kind of other short stay visas', 'Prime Time · прочие краткосрочные визы', 'capitals'),
  (2, 'Краткосрочная виза', 'Short Stay married or PACS to French citizen', 'Супруг или партнёр PACS гражданина Франции', 'municipal'),
  (3, 'Краткосрочная виза', 'Short stay other family members of a French citizen or his spouse (Ascendant, children, and Parent of a French child, or to marry a French citizen in France)', 'Семья гражданина Франции или его супруга', 'municipal'),
  (4, 'Краткосрочная виза', 'Short stay visit or settlement in France of members of a EU/EEA/CH of a EU citizen or his foreign spouse (dependent ascendant, children under 21)', 'Семья гражданина ЕС / ЕЭЗ / Швейцарии', 'municipal'),
  (5, 'Краткосрочная виза', 'Visa for family members of French/EU citizens', 'Члены семьи граждан Франции / ЕС', 'moscow_only'),
  (6, 'Краткосрочная виза', 'Держатели дипломатических или служебных паспортов', 'Дипломатический или служебный паспорт', 'all_centres'),
  (7, 'Краткосрочная виза', 'Другие краткосрочные визы', 'Другие краткосрочные визы', 'all_centres'),
  (8, 'Краткосрочная виза', 'Красткосрочная виза с деловой или профессиональной целью', 'Деловая или профессиональная поездка', 'all_centres'),
  (9, 'Краткосрочная виза', 'Краткосрочная виза для водителей, задействованных в международных перевозках', 'Водители международных перевозок', 'all_centres'),
  (10, 'Краткосрочная виза', 'Краткосрочная виза для моряков', 'Моряки', 'all_centres'),
  (11, 'Краткосрочная виза', 'Краткосрочная виза для членов летного экипажа', 'Члены лётного экипажа', 'all_centres'),
  (12, 'Национальная виза', 'Carte PRO MAE', 'Carte PRO MAE', 'all_centres'),
  (13, 'Национальная виза', 'Lecteur et assistant de langue', 'Lecteur et assistant de langue', 'all_centres'),
  (14, 'Национальная виза', 'Long Stay married or PACS to a French citizen', 'Супруг или партнёр PACS гражданина Франции', 'municipal'),
  (15, 'Национальная виза', 'Long Stay other family members of a French citizen or his spouse (Ascendant, children, and Parent of a French child)', 'Семья гражданина Франции или его супруга', 'municipal'),
  (16, 'Национальная виза', 'Salarié OFII проект "СОЮЗ"', 'Salarié OFII · проект «СОЮЗ»', 'all_centres'),
  (17, 'Национальная виза', 'Долгосрочная виза "Бенифициары положительного решения OFII о воссоединении семьи"', 'Воссоединение семьи по решению OFII', 'all_centres'),
  (18, 'Национальная виза', 'Долгосрочная виза Passeport Talent + сопровождающие члены семьи', 'Passeport Talent и сопровождающая семья', 'all_centres'),
  (19, 'Национальная виза', 'Долгосрочная виза для обучения в высшем усебном заведении', 'Обучение в вузе', 'all_centres'),
  (20, 'Национальная виза', 'Другие долгосрочные визы', 'Другие долгосрочные визы', 'all_centres'),
  (21, 'Национальная виза', 'Ученые, приглашенные французскими научно исследовательскими институтами', 'Учёные по приглашению французского института', 'all_centres')
)
insert into booking_intake.france_visa_options (id, category, vfs_name, button_label, centres)
select id, category, vfs_name, button_label, centres from options join coverage using (scope);

alter table booking_intake.requests
  add column visa_option_id smallint references booking_intake.france_visa_options(id);
