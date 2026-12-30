cd "$(dirname "$0")"
run() { # label src port isolates core users poll
  node local-server.mjs "$2" $3 0 $4 $5 >/dev/null 2>srv$3.err &
  for i in $(seq 40); do curl -s -o /dev/null -m 1 localhost:$3/__stats && break; sleep 0.5; done
  WU_PASSWORD=local-pass node loadtest.mjs --users $6 --minutes 0.7 --ramp 10 --poll $7 --port $3 --unit U1 > out$3.txt 2>&1
  echo "$1 | $6 users | $(curl -s localhost:$3/__stats) | $(grep '^รวม' out$3.txt) | $(grep '^โหลด' out$3.txt)"; curl -s localhost:$3/__quit; cat srv$3.err; rm -f out$3.txt srv$3.err; }
N=../supabase/functions/wu-api/index.ts
run "เดิม" before/index.ts 8801 10 core 10 5 & run "เดิม" before/index.ts 8802 10 core 30 5 &
run "ใหม่" $N 8803 10 core 100 15 & run "ใหม่ cache ไม่ช่วยเลย" $N 8804 700 core 100 15 &
run "ใหม่ ยังไม่รัน SQL" $N 8805 10 nocore 100 15 & wait
