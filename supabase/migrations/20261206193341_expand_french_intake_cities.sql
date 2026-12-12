alter table booking_intake.requests
  drop constraint requests_cities_check,
  add constraint requests_cities_check check (
    cardinality(cities) > 0 and cities <@ array[
      'moscow','spb','ekb','vladivostok','irkutsk','kazan','kaliningrad','krasnodar','krasnoyarsk','nizhny_novgorod','novosibirsk','omsk','perm','rostov_on_don','samara','saratov','ufa','khabarovsk'
    ]::text[]
  );
