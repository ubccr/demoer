#!/bin/sh
# demoer image runs this as root in a Debian machine, with the demo's image/ folder mounted read-only at /mnt/src.
# Each line starting with "==> " begins a step that demoer image shows with its own spinner.
set -eu

src=/mnt/src

# Package scripts would start their services in the build VM; they start when the demo boots instead.
printf '#!/bin/sh\nexit 101\n' >/usr/sbin/policy-rc.d
chmod 755 /usr/sbin/policy-rc.d

echo "==> Installing Slurm, munge and MariaDB"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends slurmctld slurmd slurm-client slurmdbd mariadb-server munge procps less >/dev/null
dpkg-query -W -f '${Package} ${Version}\n' slurmctld munge mariadb-server

echo "==> Configuring the cluster"
# kw-init sets the hostname from /etc/hostname at boot, and slurmctld only starts on the host slurm.conf names.
echo login > /etc/hostname
hostname login
printf '127.0.0.1 login node01 node02 node03 node04\n' >> /etc/hosts
install -m 644 "$src/etc/slurm.conf" "$src/etc/cgroup.conf" /etc/slurm/
install -m 600 -o slurm -g slurm "$src/etc/slurmdbd.conf" /etc/slurm/slurmdbd.conf
install -d -o slurm -g slurm /var/lib/slurm /var/lib/slurm/slurmctld
install -d /var/lib/slurm/slurmd /var/log/slurm
# The daemons create their logs readable only by themselves but keep the mode of one that exists, and slurmctld gives its log to the slurm group.
for log in slurmctld slurmdbd; do install -m 640 -o slurm -g slurm /dev/null "/var/log/slurm/$log.log"; done
for node in node01 node02 node03 node04; do install -m 640 -g adm /dev/null "/var/log/slurm/slurmd-$node.log"; done
usermod -aG adm,slurm user
install -m 755 "$src/slurm-nodes.init" /etc/init.d/slurm-nodes
install -m 755 "$src/slurm-cluster.init" /etc/init.d/slurm-cluster
install -m 644 "$src/slurm-ready.sh" /etc/profile.d/slurm-ready.sh
install -m 644 "$src/etc/mariadb.cnf" /etc/mysql/mariadb.conf.d/60-demo.cnf
# MariaDB's init script runs this on every start to upgrade and check tables, which slows the boot on the one emulated CPU.
printf '#!/bin/sh\nexit 0\n' > /etc/mysql/debian-start

echo "==> Creating the accounting database"
/etc/init.d/mariadb start
mariadb <<'SQL'
CREATE DATABASE slurm_acct_db;
CREATE USER 'slurm'@'localhost' IDENTIFIED BY 'slurm';
GRANT ALL ON slurm_acct_db.* TO 'slurm'@'localhost';
SQL
/etc/init.d/munge start
/etc/init.d/slurmdbd start
i=0
until sacctmgr -n list cluster >/dev/null 2>&1; do
  i=$((i + 1))
  [ "$i" -le 120 ] || { cat /var/log/slurm/slurmdbd.log >&2; exit 1; }
  sleep 1
done
sacctmgr -i add cluster demo
sacctmgr -i add account research
sacctmgr -i add account teaching
sacctmgr -i add user user Account=research
sacctmgr -i add user user Account=teaching
sacctmgr -n list associations format=Cluster,Account,User
/etc/init.d/slurmdbd stop
/etc/init.d/munge stop
/etc/init.d/mariadb stop

echo "==> Starting the services at boot"
# slurm-cluster starts the others in order, so they lose their own links; dependents go first, or update-rc.d refuses.
for name in slurmctld slurmd slurmdbd mariadb munge; do update-rc.d -f "$name" remove; done
update-rc.d slurm-cluster defaults
ls /etc/rc2.d
rm /usr/sbin/policy-rc.d
