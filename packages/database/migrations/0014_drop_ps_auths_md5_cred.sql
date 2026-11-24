-- md5_cred is a deprecated alias for the MD5 password_digest in Asterisk 22.
-- IF EXISTS keeps this safe on databases where the column was already dropped.
ALTER TABLE "ps_auths" DROP COLUMN IF EXISTS "md5_cred";
