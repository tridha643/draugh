\o /dev/null
\if :restarted
  -- The last restore dropped b and reset a to v1. The intervening versions still exist.
  do $$
  begin
    assert (select seq = 5 from boards where id = 'demo');
    assert (select cards = (select cards from revisions where board = 'demo' and seq = 1)
            from revisions where board = 'demo' and seq = 5 and source_seq = 1);
    assert (select cards -> 'a' ->> 'content' = 'second' and author = 'agent@test'
            from revisions where board = 'demo' and seq = 3);
    assert (select cards -> 'a' ->> 'content' = 'first' and cards -> 'a' ->> 'rev' = '3'
              and cards -> 'b' ->> 'content' = 'keep' and source_seq = 1
            from revisions where board = 'demo' and seq = 4);
  end $$;
  \echo 'History and restored head survived restart'
\else
  insert into boards (id) values ('demo'), ('other');
  -- Kyber's delivery cursor is independent of the board seq.
  create function expect_delta(cursor_seq bigint, worker_epoch bigint, subscription bigint,
                               n int, kind text, card text) returns bigint language plpgsql as $$
  declare
    msg record;
  begin
    select * into strict msg from kyber.next(42, cursor_seq, 5000, worker_epoch);
    assert msg.sub = subscription and msg.body::jsonb -> 'edits' =
      jsonb_build_array(jsonb_build_array('a', n-1, jsonb_build_array(n::text, kind, card))),
      'unexpected Kyber message: ' || msg.body::text;
    raise notice 'Kyber delivered %', msg.body::jsonb -> 'edits';
    return msg.seq;
  end $$;
\endif

select id, epoch from kyber.subscribe(42,
  $query$select seq, event, card_id from revisions where board = 'demo' order by seq$query$)
\gset
select seq as cursor_seq, body::jsonb -> 'rows' as initial from kyber.next(42, 0, 5000, :epoch)
where sub = :id
\gset
-- Reconnect so writes happen on a different backend from the subscription.
\connect postgres
\if :restarted
  select 1 as ok where :'initial'::jsonb = '[
    ["1","card.written","a"], ["2","card.written","b"], ["3","card.written","a"],
    ["4","card.reverted","a"], ["5","board.restored",null]
  ]'::jsonb \gset
  select restore_board('demo', 3, 'human@test');
  select expect_delta(:cursor_seq, :epoch, :id, 6, 'board.restored', null);
  do $$
  begin
    assert (select cards = (select cards from revisions where board = 'demo' and seq = 3)
            from revisions where board = 'demo' and seq = 6 and source_seq = 3);
  end $$;
  \echo 'Reconnected, replayed and undid the restore'
\else
  select 1 as ok where :'initial'::jsonb = '[]'::jsonb \gset
  select write_card('other', 'unrelated', 'ignore', null, 'agent@test');
  begin;
  select write_card('demo', 'discard', 'discard', null, 'agent@test');
  rollback;
  select 1 as ok where not exists (select from kyber.next(42, :cursor_seq, 250, :epoch)) \gset
  \echo 'No event for an unrelated board or rolled-back write'
  select write_card('demo', 'a', 'first', null, 'human@test');
  select expect_delta(:cursor_seq, :epoch, :id, 1, 'card.written', 'a') as cursor_seq \gset
  select write_card('demo', 'b', 'keep', null, 'agent@test');
  select expect_delta(:cursor_seq, :epoch, :id, 2, 'card.written', 'b') as cursor_seq \gset
  select write_card('demo', 'a', 'second',
    'sha256:a7937b64b8caa58f03721bb6bacf5c78cb235febe0e70b1b84cd99541461a08e', 'agent@test');
  select expect_delta(:cursor_seq, :epoch, :id, 3, 'card.written', 'a') as cursor_seq \gset

  do $$
  begin
    begin
      perform write_card('demo', 'a', 'stale', cards -> 'a' ->> 'baseVersion', 'human@test')
        from revisions where board = 'demo' and seq = 1;
      assert false, 'accepted stale write';
    exception when raise_exception then
      assert sqlerrm = 'stale baseVersion';
    end;
    begin
      perform write_card('demo', 'b', null, cards -> 'b' ->> 'baseVersion', 'human@test', 1)
        from revisions where board = 'demo' and seq = 3;
      assert false, 'reverted b to a snapshot before it existed';
    exception when no_data_found then null;
    end;
    begin
      perform restore_board('other', 3, 'human@test');
      assert false, 'accepted snapshot from another board';
    exception when no_data_found then null;
    end;
    assert (select seq = 1 from boards where id = 'other');
    assert (select seq = 3 from boards where id = 'demo');
  end $$;
  \echo 'Rejected stale edit, missing card revision and cross-board restore'
  select write_card('demo', 'a', null,
    'sha256:16367aacb67a4a017c8da8ab95682ccb390863780f7114dda0a0e0c55644c7c4', 'human@test', 1);
  select expect_delta(:cursor_seq, :epoch, :id, 4, 'card.reverted', 'a') as cursor_seq \gset
  select restore_board('demo', 1, 'human@test');
  select expect_delta(:cursor_seq, :epoch, :id, 5, 'board.restored', null);
\endif
select kyber.unsubscribe(:id);
