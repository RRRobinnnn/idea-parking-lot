#!/bin/zsh
cd -- "${0:A:h}" || exit 1

address="http://127.0.0.1:8765/"
if /usr/bin/curl --noproxy '*' --silent --fail --max-time 2 --output /dev/null "${address}api/session"; then
  if /usr/bin/curl --noproxy '*' --silent --fail --max-time 2 "${address}api/session" | /usr/bin/python3 -c 'import json,sys; x=json.load(sys.stdin); sys.exit(not (type(x.get("authorized")) is bool and "user" in x))'; then
    /usr/bin/open "$address"
    exit $?
  fi
  print '8765 端口正在运行旧版或其他程序。请先关闭旧服务，然后再次打开此启动器。'
  exit 1
fi

print '这是本机网页测试版。按 Control-C 可以停止服务。'
exec /usr/bin/python3 server.py --open-browser
