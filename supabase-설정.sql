-- =====================================================================
-- 자유탐구 설계소 — 공용 서버(Supabase) 준비용 SQL
--
-- 쓰는 방법
--   1) https://supabase.com 에서 무료 계정을 만들고 새 프로젝트를 만듭니다.
--   2) 왼쪽 메뉴 SQL Editor 를 열고, 이 파일 내용을 전부 붙여넣고 RUN 을 누릅니다.
--   3) 왼쪽 메뉴 Project Settings → API 에서 아래 두 값을 복사합니다.
--        · Project URL       (예: https://abcdefgh.supabase.co)
--        · anon public key   (아주 긴 문자열. service_role 키가 아닙니다!)
--   4) 앱의 [공용 서버 설정] 화면에 두 값과 학급 코드를 넣습니다.
--
-- 학급 코드는 비밀번호 구실을 합니다. 아래 정책은 x-class-code 헤더가
-- 행의 class_code 와 같을 때만 읽기·쓰기를 허용하므로, 코드를 모르면
-- 다른 학급의 계획서를 볼 수 없습니다. 추측하기 어렵게 정하세요.
--   좋은 예: bidu-2026-science-7f3a      나쁜 예: 1234, science
-- =====================================================================

create table if not exists public.plans (
  id          text        primary key,          -- 앱이 만든 계획서 아이디
  class_code  text        not null,             -- 학급 코드
  title       text,                             -- 목록 표시용
  student     text,                             -- 목록 표시용
  updated_ms  bigint      not null default 0,   -- 앱의 수정 시각(밀리초)
  payload     jsonb       not null,             -- 계획서 전체
  created_at  timestamptz not null default now()
);

create index if not exists plans_class_idx on public.plans (class_code, updated_ms desc);

alter table public.plans enable row level security;

-- 요청 헤더에서 학급 코드를 꺼냅니다. 헤더가 없으면 null 이라 어떤 행과도 맞지 않습니다.
-- search_path 을 비워 고정합니다. 고정하지 않으면 호출자가 search_path 를 바꿔
-- 다른 스키마의 같은 이름 함수를 타게 만들 여지가 있습니다(Supabase 보안 권고 0011).
create or replace function public.req_class_code()
returns text
language sql
stable
set search_path = ''
as $$
  select nullif(
    current_setting('request.headers', true)::json ->> 'x-class-code',
    ''
  );
$$;

drop policy if exists plans_select on public.plans;
drop policy if exists plans_insert on public.plans;
drop policy if exists plans_update on public.plans;
drop policy if exists plans_delete on public.plans;

-- 같은 학급 코드를 제시한 요청만 읽을 수 있습니다.
create policy plans_select on public.plans
  for select to anon, authenticated
  using (class_code = public.req_class_code());

-- 넣을 때도 자기 학급 코드로만 넣을 수 있습니다.
create policy plans_insert on public.plans
  for insert to anon, authenticated
  with check (class_code = public.req_class_code());

-- 같은 학급 안에서만 수정할 수 있습니다.
-- (학생이 자기 계획서를 고치고, 교사가 피드백을 적는 경로가 모두 이것입니다.
--  계획서 아이디를 알아야 수정이 가능하고, 아이디는 추측할 수 없는 임의 문자열입니다.)
create policy plans_update on public.plans
  for update to anon, authenticated
  using (class_code = public.req_class_code())
  with check (class_code = public.req_class_code());

create policy plans_delete on public.plans
  for delete to anon, authenticated
  using (class_code = public.req_class_code());

-- =====================================================================
-- 확인용: 아래를 실행하면 정책이 걸린 것을 볼 수 있습니다.
--   select policyname, cmd from pg_policies where tablename = 'plans';
--
-- 학년이 바뀌어 계획서를 정리하고 싶을 때 (학급 코드를 바꿔 넣으세요):
--   delete from public.plans where class_code = 'bidu-2026-science-7f3a';
-- =====================================================================
