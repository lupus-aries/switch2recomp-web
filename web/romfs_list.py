#!/usr/bin/env python3
# romfs_list.py <romfs dir> > <romfs dir>.list : the folder tree in the order the runtime's scan() walks it
# (per folder: subfolders first, then files, each sorted by bytes), for the web build's scan_manifest()
import os, sys
def walk(d, depth, out):
    ents = os.listdir(d)
    dirs = sorted((e for e in ents if os.path.isdir(os.path.join(d, e))), key=lambda e: e.encode())
    files = sorted((e for e in ents if not os.path.isdir(os.path.join(d, e))), key=lambda e: e.encode())
    for e in dirs: out.write('D %d %s\n' % (depth, e)); walk(os.path.join(d, e), depth + 1, out)
    for e in files: out.write('F %d %d %s\n' % (depth, os.path.getsize(os.path.join(d, e)), e))
walk(sys.argv[1], 1, sys.stdout)
