#!/bin/sh
set -eu

role=$1
root=$2
install -d -m 0755 /run/sshd /etc/ssh/sshd_config.d
install -d -m 0700 /root/.ssh

for account in operator unrelated; do
    useradd --create-home --shell /bin/sh "$account"
    install -d -m 0700 -o "$account" -g "$account" "/home/$account/.ssh"
done

case "$role" in
    target)
        install -m 0600 -o operator -g operator "$root/operator.pub" /home/operator/.ssh/authorized_keys
        install -m 0600 -o unrelated -g unrelated "$root/unrelated.pub" /home/unrelated/.ssh/authorized_keys
        printf '%s\n' 'operator ALL=(root) NOPASSWD: /opt/Ptah/resources/bin/ptah-tunnel-key install, /opt/Ptah/resources/bin/ptah-tunnel-key remove' >/etc/sudoers.d/ptah-fixture
        chmod 0440 /etc/sudoers.d/ptah-fixture
        ssh-keygen -q -t ed25519 -N '' -f /run/changed_host_key
        ;;
    bastion)
        install -m 0600 -o operator -g operator "$root/bastion.pub" /home/operator/.ssh/authorized_keys
        ;;
    *) exit 64 ;;
esac

# Keep the stock config path, daemon argv and pid-file path for the packaged helper.
rm -f /etc/ssh/ssh_host_*
ssh-keygen -q -t ed25519 -N '' -f /etc/ssh/ssh_host_ed25519_key
cat > /etc/ssh/sshd_config <<'CONFIG'
Include /etc/ssh/sshd_config.d/*.conf
HostKey /etc/ssh/ssh_host_ed25519_key
UsePAM yes
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
AllowTcpForwarding yes
AllowStreamLocalForwarding yes
Subsystem sftp /usr/lib/openssh/sftp-server
CONFIG
/usr/sbin/sshd -t

if [ "$role" = target ]; then
    node - "$root" <<'NODE' &
const net = require('node:net');
const root = process.argv[2];
function relay(socket) {
  const upstream = net.connect(root + '/worker.sock');
  socket.on('error', () => upstream.destroy());
  upstream.on('error', () => socket.destroy());
  socket.on('close', () => upstream.destroy());
  upstream.on('close', () => socket.destroy());
  socket.pipe(upstream).pipe(socket);
}
const marker = (socket) => socket.end('fixture destination\n');
net.createServer(relay).listen(41873, '127.0.0.1');
net.createServer(relay).listen(41875, '127.0.0.1');
net.createServer(marker).listen(41874, '127.0.0.1');
net.createServer(marker).listen(41873, '127.0.0.2');
net.createServer(marker).listen('/run/fixture-stream.sock', () => {
  require('node:fs').chmodSync('/run/fixture-stream.sock', 0o777);
});
NODE
fi

exec /usr/sbin/sshd -D -e
