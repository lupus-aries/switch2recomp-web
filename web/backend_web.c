/* SwitchRecomp web backend - window, input and GL context for the browser build.
   GL calls go to wgl (web/wgl_*.c), which runs on the glq replay thread */
#include "rt.h"
#include "gpu.h"
static volatile int g_ww=1280, g_wh=720;
static int g_seconds=0, g_maxframes=-1; static u64 g_start;
u64 g_web_swaps;

void backend_ini(const char* k, const char* v){
  if(!strcmp(k,"seconds")) g_seconds=atoi(v);
  else if(!strcmp(k,"frames")) g_maxframes=atoi(v);
}
int backend_vk_window(void** d, void** s, int* w, int* h){ (void)d;(void)s;(void)w;(void)h; return 0; }
int video_has_gl(void){ return 1; }
void video_init(const char* title){ (void)title; g_start=plat_ns(); extern void gpu_gl_start(void); gpu_gl_start(); }
int backend_gl_create(void){ return 1; }
extern void* wgl_proc(const char*);
void* backend_gl_proc(const char* n){ return wgl_proc(n); }
extern void wglj_present(void);
void backend_gl_swap(void){ g_web_swaps++; wglj_present(); }
int backend_gl_worker_current(void){ return 0; }
void backend_window_size(int* w, int* h){ *w=g_ww; *h=g_wh; }
void video_present_rgba(const u32* px, int w, int h, int stride){ extern void gpu_gl_present_cpu(const u32*,int,int,int); gpu_gl_present_cpu(px,w,h,stride); }
/* input from the page (main thread writes it, see shell.html): Switch button bits + sticks */
typedef struct { volatile u64 buttons; volatile i32 lx, ly, rx, ry; } WebInput;
static WebInput g_wi;
#include <emscripten.h>
EMSCRIPTEN_KEEPALIVE void* swr_web_input(void){ return (void*)&g_wi; }
void video_poll(void){
  u64 b=g_wi.buttons; i32 lx=g_wi.lx, ly=g_wi.ly, rx=g_wi.rx, ry=g_wi.ry;
  /* stick-as-button bits 16..23, like the desktop backends */
  if(lx<-16000) b|=1ull<<16; if(ly>16000) b|=1ull<<17; if(lx>16000) b|=1ull<<18; if(ly<-16000) b|=1ull<<19;
  if(rx<-16000) b|=1ull<<20; if(ry>16000) b|=1ull<<21; if(rx>16000) b|=1ull<<22; if(ry<-16000) b|=1ull<<23;
  g_pad.buttons=b; g_pad.lx=lx; g_pad.ly=ly; g_pad.rx=rx; g_pad.ry=ry; }
void frontend_frame(void){
  u64 el=plat_ns()-g_start;
  if((g_maxframes>=0 && g_frames>=g_maxframes) || (g_seconds && el>=(u64)g_seconds*1000000000ull)){
    fprintf(stderr,"\nframes=%d swaps=%llu\n",g_frames,(unsigned long long)g_web_swaps);
    { extern void wgl_dump_counts(FILE*); FILE* f=fopen(getenv("WGL_COUNTS")? getenv("WGL_COUNTS") : "/dev/null","w"); if(f){ wgl_dump_counts(f); fclose(f); } }
    extern void save_hints(void); save_hints(); fflush(NULL); _exit(0); }
}
int backend_glq_ok(void){ return 1; }
unsigned long swr_x11_window(void){ return 0; }
