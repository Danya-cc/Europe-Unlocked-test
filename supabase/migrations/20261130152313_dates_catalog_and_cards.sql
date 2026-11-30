create table posting.dates_countries (
  code text primary key, name text not null, destination text not null, flag text not null
);
insert into posting.dates_countries values
('FR','Франция','во Францию','🇫🇷'), ('DE','Германия','в Германию','🇩🇪'), ('IT','Италия','в Италию','🇮🇹');

create table posting.dates_cities (
  code text primary key, name text not null, location text not null, zone text not null
);
insert into posting.dates_cities values
('moscow','Москва','в Москве','Europe/Moscow'),
('spb','Санкт-Петербург','в Санкт-Петербурге','Europe/Moscow'),
('ekb','Екатеринбург','в Екатеринбурге','Asia/Yekaterinburg'),
('kazan','Казань','в Казани','Europe/Moscow'),
('nizhny','Нижний Новгород','в Нижнем Новгороде','Europe/Moscow'),
('novosibirsk','Новосибирск','в Новосибирске','Asia/Novosibirsk'),
('rostov','Ростов-на-Дону','в Ростове-на-Дону','Europe/Moscow'),
('krasnodar','Краснодар','в Краснодаре','Europe/Moscow');

create table posting.dates_routes (
  country text references posting.dates_countries, city text references posting.dates_cities,
  status text not null default 'candidate' check (status in ('candidate','verified','unavailable')),
  primary key(country,city)
);
insert into posting.dates_routes(country,city)
select c.code,t.code from posting.dates_countries c cross join posting.dates_cities t;

-- Each row represents one successful full check for a city and booking option.
create table posting.dates_checks (
  country text not null, city text not null, operator text not null, category text not null,
  url text not null, checked_at timestamptz not null, slots jsonb not null,
  primary key(country,city,operator,category,url),
  foreign key(country,city) references posting.dates_routes
);
create table posting.dates_cards (
  id bigint generated always as identity primary key, checked_at timestamptz not null, payload jsonb not null
);
alter table posting.dates_countries enable row level security;
revoke all on posting.dates_countries from public, anon, authenticated;
alter table posting.dates_cities enable row level security;
revoke all on posting.dates_cities from public, anon, authenticated;
alter table posting.dates_routes enable row level security;
revoke all on posting.dates_routes from public, anon, authenticated;
alter table posting.dates_checks enable row level security;
revoke all on posting.dates_checks from public, anon, authenticated;
alter table posting.dates_cards enable row level security;
revoke all on posting.dates_cards from public, anon, authenticated;
