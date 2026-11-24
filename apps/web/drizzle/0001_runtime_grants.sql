GRANT SELECT ON users, auth_accounts, auth_sessions, equipment, loans, events, cabinets TO skab_app;
--> statement-breakpoint
GRANT INSERT, DELETE ON auth_sessions TO skab_app;
--> statement-breakpoint
GRANT INSERT ON equipment, events TO skab_app;
--> statement-breakpoint
GRANT UPDATE (name, description, category, serial_number, status, updated_at) ON equipment TO skab_app;
