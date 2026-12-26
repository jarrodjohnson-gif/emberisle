#!/bin/bash
# samples total cpu% and the gpu process' busiest threads every 20s
while :; do
 a=($(head -1 /proc/stat)); top -H -b -n 2 -d 5 -w 200 | awk '/^top/{n++} n==2 && $9>8 {print $9, $12, $13}' | sort -rn | head -7 | tr '\n' ';'
 b=($(head -1 /proc/stat)); t=0;for i in 1 2 3 4 5 6 7 8;do t=$((t+b[i]-a[i]));done; id=$((b[4]+b[5]-a[4]-a[5])); echo " CPU $((100*(t-id)/t))%"; sleep 12
done
