#!/bin/zsh
cd -- "${0:A:h}" || exit 1
print '请先在本机测试网页注册你的账号。此操作只会把旧版灵感放进该本机账号。'
read -r 'parking_email?你刚注册的邮箱：'
[[ -n "$parking_email" ]] || exit 1
exec /usr/bin/python3 server.py --claim-legacy "$parking_email"
