#!/bin/sh
# Build a local, no-traffic driving graph. Use an isolated directory for each snapshot.
set -eu
root=${1:-data/roads}
mkdir -p "$root"
cd "$root"
image=ghcr.io/project-osrm/osrm-backend:v5.27.1
if [ ! -s hk.osm.pbf ]; then
    curl -fLsS --retry 2 -o hk.osm.pbf.part https://download.geofabrik.de/asia/china/hong-kong-latest.osm.pbf
    mv hk.osm.pbf.part hk.osm.pbf
fi
build_graph() {
    docker run --rm --network none -v "$PWD:/data" "$image" "$@" --threads 2
}
build_graph osrm-extract -p /opt/car.lua /data/hk.osm.pbf
build_graph osrm-partition /data/hk.osrm
build_graph osrm-customize /data/hk.osrm
docker run --rm -d --name toc-hk-routes -p 127.0.0.1:15051:5000 -v "$PWD:/data:ro" "$image" \
    osrm-routed --threads 2 --algorithm mld /data/hk.osrm
