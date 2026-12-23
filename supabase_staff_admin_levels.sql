-- Primary and secondary HQ administrators.
--
-- Both levels keep role = 'hq_admin', so every existing policy and RPC that
-- checks hq_admin still applies to them. The level only matters to
-- /api/admin/staff: a secondary admin can manage PIC accounts but cannot
-- create, change or deactivate any hq_admin account.
--
-- Run once in the Supabase SQL editor. Safe to re-run.

ALTER TABLE public.staff_roles
    ADD COLUMN IF NOT EXISTS admin_level VARCHAR(20);

ALTER TABLE public.staff_roles
    DROP CONSTRAINT IF EXISTS staff_roles_admin_level_check;

ALTER TABLE public.staff_roles
    ADD CONSTRAINT staff_roles_admin_level_check
    CHECK (
        (role = 'hq_admin' AND admin_level IN ('primary', 'secondary'))
        OR (role <> 'hq_admin' AND admin_level IS NULL)
    ) NOT VALID;

-- Every admin that exists today keeps full control.
UPDATE public.staff_roles SET admin_level = 'primary'
    WHERE role = 'hq_admin' AND admin_level IS NULL;
UPDATE public.staff_roles SET admin_level = NULL
    WHERE role <> 'hq_admin' AND admin_level IS NOT NULL;

ALTER TABLE public.staff_roles VALIDATE CONSTRAINT staff_roles_admin_level_check;
