-- Guest match RPCs are callable only by service_role (the /try server actions use the service client).
-- Revoke from PUBLIC too: revoking from anon alone would leave the default PUBLIC grant in place.
revoke execute on function public.guest_start(text, text) from public, anon, authenticated;
revoke execute on function public.guest_answer(uuid, text, int, text) from public, anon, authenticated;
revoke execute on function public.guest_finish(uuid, text) from public, anon, authenticated;

grant execute on function public.guest_start(text, text) to service_role;
grant execute on function public.guest_answer(uuid, text, int, text) to service_role;
grant execute on function public.guest_finish(uuid, text) to service_role;
