# /etc/init.d/slurm-cluster starts the cluster in the background, so an interactive login shell waits here until it is up.
if [ ! -e /run/slurm-cluster.ready ] && [ -t 1 ]; then
  case $- in
    *i*)
      printf 'Starting the cluster...'
      _waited=0
      while [ ! -e /run/slurm-cluster.ready ] && [ "$_waited" -lt 360 ]; do
        sleep 0.5
        _waited=$((_waited + 1))
      done
      if [ -e /run/slurm-cluster.ready ]; then
        printf ' ready.\n\n'
      else
        printf '\nThe cluster has not started. Its startup log is /var/log/slurm/startup.log.\n\n'
      fi
      unset _waited
      ;;
  esac
fi
