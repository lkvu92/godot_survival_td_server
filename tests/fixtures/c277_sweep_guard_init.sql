-- Use only on a disposable empty database.
CREATE SCHEMA log_economy;
CREATE TABLE public.storage(collection text,key text,user_id uuid,value jsonb,version text,read int,write int,create_time timestamptz,update_time timestamptz);
