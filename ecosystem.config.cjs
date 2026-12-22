module.exports = {
  apps: [{
    name: 'web-clipboard',
    cwd: __dirname,
    script: 'server.js',
    node_args: '--env-file=.env',
    // 登录会话和写入队列都在进程内，同一数据目录只能有一个写入者。
    exec_mode: 'fork',
    instances: 1,
    kill_timeout: 10000,
    env: { NODE_ENV: 'production' }
  }]
};
