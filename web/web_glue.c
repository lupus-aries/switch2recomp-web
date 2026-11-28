/* SwitchRecomp web glue - the game's code is linked statically into the wasm, and argv[1] can name the game
   (path of the exe without extension; <path>.ini and <path>_data/ are next to it) */
#include <string.h>
struct SwrModule;
const struct SwrModule* swr_module(void);
const struct SwrModule* swr_module_static(void){ return swr_module(); }
int swr_main(int argc, char** argv);
int main(int argc, char** argv){
  static char* av[64]; int n=0;
  av[n++]= (argc>1 && strncmp(argv[1],"--",2))? argv[1] : (char*)"/game/game";
  for(int i=1;i<argc && n<63;i++) if(i!=1 || !strncmp(argv[1],"--",2)) av[n++]=argv[i];
  av[n]=0; return swr_main(n,av);
}
