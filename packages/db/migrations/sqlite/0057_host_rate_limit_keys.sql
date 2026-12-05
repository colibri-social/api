CREATE TABLE `host_rate_limit_keys` (
	`community` text PRIMARY KEY NOT NULL,
	`pds_endpoint` text NOT NULL,
	`key_ciphertext_base64` text NOT NULL,
	`key_nonce_base64` text NOT NULL,
	`set_by` text NOT NULL,
	`set_at` text NOT NULL,
	`rejected_at` text
);
