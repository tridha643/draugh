-- Each revision holds the complete set of text cards for this small prototype.
-- The caller supplies a trusted author and enforces human-only board restores.
create table boards (
  id text primary key,
  seq bigint not null default 0
);

create table revisions (
  board text references boards,
  seq bigint,
  event text not null,
  card_id text,
  source_seq bigint,
  author text not null,
  created_at timestamptz not null default clock_timestamp(),
  cards jsonb not null,
  primary key (board, seq),
  foreign key (board, source_seq) references revisions
);

create function write_card(
  p_board text, p_id text, p_content text, p_base_version text, p_author text,
  p_revert_from bigint default null
) returns bigint language plpgsql as $$
declare
  n bigint;
  snapshot jsonb := '{}';
  card jsonb;
  kind text := 'card.written';
begin
  -- Serialize writers per board. A failed check rolls back the counter too.
  update boards set seq = seq + 1 where id = p_board returning seq into strict n;
  if n > 1 then
    select cards into strict snapshot from revisions where board = p_board and seq = n - 1;
  end if;
  card := snapshot -> p_id;
  if (card ->> 'baseVersion') is distinct from p_base_version then
    raise exception 'stale baseVersion';
  end if;

  if p_revert_from is not null then
    select cards -> p_id ->> 'content' into strict p_content from revisions
      where board = p_board and seq = p_revert_from and cards ? p_id and card is not null;
    kind := 'card.reverted';
  end if;
  if p_content is null then raise exception 'missing content'; end if;
  card := jsonb_build_object(
    'content', p_content,
    'baseVersion', 'sha256:' || encode(sha256(convert_to(p_content, 'UTF8')), 'hex'),
    'rev', coalesce((card ->> 'rev')::int, 0) + 1
  );
  insert into revisions (board, seq, event, card_id, source_seq, author, cards)
    values (p_board, n, kind, p_id, p_revert_from, p_author, jsonb_set(snapshot, array[p_id], card));
  return n;
end $$;

create function restore_board(p_board text, p_target bigint, p_author text)
returns bigint language plpgsql as $$
declare
  n bigint;
  snapshot jsonb;
begin
  update boards set seq = seq + 1 where id = p_board returning seq into strict n;
  select cards into strict snapshot from revisions where board = p_board and seq = p_target;
  insert into revisions (board, seq, event, source_seq, author, cards)
    values (p_board, n, 'board.restored', p_target, p_author, snapshot);
  return n;
end $$;
