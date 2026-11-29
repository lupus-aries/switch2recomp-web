/* wgl unit test: drives web/wgl_lib.js the way the GL renderer does, in the browser, one step per pump.
   build: web/test/build.sh; open wgltest.html (needs COOP/COEP, serve.py) and read the console */
#include <GL/glcorearb.h>
#include <emscripten.h>
#include <stdio.h>
#include <string.h>
#include <math.h>
#include <pthread.h>
extern void* wgl_proc(const char*);
extern void wglj_start(void);
#define F(n) static PFN##n##PROC n
#define L(n,N) n=(PFN##N##PROC)wgl_proc(#n)
static PFNGLGENTEXTURESPROC glGenTextures; static PFNGLBINDTEXTUREPROC glBindTexture; static PFNGLTEXSTORAGE2DPROC glTexStorage2D;
static PFNGLGENFRAMEBUFFERSPROC glGenFramebuffers; static PFNGLBINDFRAMEBUFFERPROC glBindFramebuffer; static PFNGLFRAMEBUFFERTEXTURE2DPROC glFramebufferTexture2D;
static PFNGLCLEARBUFFERFVPROC glClearBufferfv; static PFNGLREADPIXELSPROC glReadPixels; static PFNGLCREATESHADERPROC glCreateShader; static PFNGLSHADERSOURCEPROC glShaderSource;
static PFNGLCOMPILESHADERPROC glCompileShader; static PFNGLCREATEPROGRAMPROC glCreateProgram; static PFNGLATTACHSHADERPROC glAttachShader; static PFNGLLINKPROGRAMPROC glLinkProgram;
static PFNGLUSEPROGRAMPROC glUseProgram; static PFNGLDRAWARRAYSPROC glDrawArrays; static PFNGLVIEWPORTPROC glViewport; static PFNGLTEXSUBIMAGE2DPROC glTexSubImage2D;
static PFNGLACTIVETEXTUREPROC glActiveTexture; static PFNGLGENBUFFERSPROC glGenBuffers; static PFNGLBINDBUFFERPROC glBindBuffer; static PFNGLBUFFERDATAPROC glBufferData;
static PFNGLBINDBUFFERBASEPROC glBindBufferBase; static PFNGLDRAWBUFFERSPROC glDrawBuffers; static PFNGLGETSHADERIVPROC glGetShaderiv; static PFNGLCOLORMASKIPROC glColorMaski;
static PFNGLENABLEVERTEXATTRIBARRAYPROC glEnableVertexAttribArray; static PFNGLVERTEXATTRIBPOINTERPROC glVertexAttribPointer; static PFNGLGENVERTEXARRAYSPROC glGenVertexArrays; static PFNGLBINDVERTEXARRAYPROC glBindVertexArray;
static PFNGLGETUNIFORMLOCATIONPROC glGetUniformLocation; static PFNGLUNIFORM4FVPROC glUniform4fv;
static void load(void){
  L(glGenTextures,GLGENTEXTURES); L(glBindTexture,GLBINDTEXTURE); L(glTexStorage2D,GLTEXSTORAGE2D); L(glGenFramebuffers,GLGENFRAMEBUFFERS); L(glBindFramebuffer,GLBINDFRAMEBUFFER);
  L(glFramebufferTexture2D,GLFRAMEBUFFERTEXTURE2D); L(glClearBufferfv,GLCLEARBUFFERFV); L(glReadPixels,GLREADPIXELS); L(glCreateShader,GLCREATESHADER); L(glShaderSource,GLSHADERSOURCE);
  L(glCompileShader,GLCOMPILESHADER); L(glCreateProgram,GLCREATEPROGRAM); L(glAttachShader,GLATTACHSHADER); L(glLinkProgram,GLLINKPROGRAM); L(glUseProgram,GLUSEPROGRAM);
  L(glDrawArrays,GLDRAWARRAYS); L(glViewport,GLVIEWPORT); L(glTexSubImage2D,GLTEXSUBIMAGE2D); L(glActiveTexture,GLACTIVETEXTURE); L(glGenBuffers,GLGENBUFFERS);
  L(glBindBuffer,GLBINDBUFFER); L(glBufferData,GLBUFFERDATA); L(glBindBufferBase,GLBINDBUFFERBASE); L(glDrawBuffers,GLDRAWBUFFERS); L(glGetShaderiv,GLGETSHADERIV); L(glColorMaski,GLCOLORMASKI);
  L(glEnableVertexAttribArray,GLENABLEVERTEXATTRIBARRAY); L(glVertexAttribPointer,GLVERTEXATTRIBPOINTER); L(glGenVertexArrays,GLGENVERTEXARRAYS); L(glBindVertexArray,GLBINDVERTEXARRAY);
  L(glGetUniformLocation,GLGETUNIFORMLOCATION); L(glUniform4fv,GLUNIFORM4FV); }
static GLuint sh(GLenum t, const char* s){ GLuint h=glCreateShader(t); glShaderSource(h,1,&s,NULL); glCompileShader(h); GLint ok=0; glGetShaderiv(h,GL_COMPILE_STATUS,&ok); if(!ok) printf("shader failed\n"); return h; }
static GLuint prog(const char* vs, const char* fs){ GLuint p=glCreateProgram(); glAttachShader(p,sh(GL_VERTEX_SHADER,vs)); glAttachShader(p,sh(GL_FRAGMENT_SHADER,fs)); glLinkProgram(p); return p; }
static GLuint target(GLenum fmt, int w, int h){ GLuint t,f; glGenTextures(1,&t); glBindTexture(GL_TEXTURE_2D,t); glTexStorage2D(GL_TEXTURE_2D,1,fmt,w,h);
  glGenFramebuffers(1,&f); glBindFramebuffer(GL_FRAMEBUFFER,f); glFramebufferTexture2D(GL_FRAMEBUFFER,GL_COLOR_ATTACHMENT0,GL_TEXTURE_2D,t,0); GLenum b=GL_COLOR_ATTACHMENT0; glDrawBuffers(1,&b); glViewport(0,0,w,h); return f; }
static const char* VS="#version 430 core\nvoid main(){ vec2 p=vec2(float((gl_VertexID&1)*4-1),float((gl_VertexID>>1)*4-1)); gl_Position=vec4(p,0.0,1.0); }";
static float px[64]; static unsigned char pb[64]; static int step, fails;
static void check(const char* name, const float* want, int n){ int ok=1; for(int i=0;i<n;i++) if(fabsf(px[i]-want[i])>0.02f) ok=0; if(!ok) fails++;
  printf("%-28s %s  got %.3f %.3f %.3f %.3f\n",name,ok? "ok  " : "FAIL",px[0],px[1],px[2],px[3]); }
EMSCRIPTEN_KEEPALIVE void glq_web_ready(int ok){ printf("ready %d\n",ok); load(); }
EMSCRIPTEN_KEEPALIVE void glq_web_unpark(void){}
EMSCRIPTEN_KEEPALIVE unsigned long long glq_web_head_addr(void){ static int h; return (unsigned long long)(size_t)&h; }
EMSCRIPTEN_KEEPALIVE int glq_web_pump(void){
  switch(step++){
  case 0: { target(GL_RGBA32F,4,4); float c[4]={0.25f,0.5f,0.75f,1}; glClearBufferfv(GL_COLOR,0,c); memset(px,0,sizeof px); glReadPixels(0,0,1,1,GL_RGBA,GL_FLOAT,px); return 1; }
  case 1: { float w[4]={0.25f,0.5f,0.75f,1}; check("clear rgba32f",w,4); return 1; }
  case 2: { target(GL_RGBA16F,4,4); GLuint p=prog(VS,"#version 430 core\nout vec4 o; void main(){ o=vec4(0.1,0.2,0.3,0.4); }"); glUseProgram(p); glDrawArrays(GL_TRIANGLES,0,3);
    memset(px,0,sizeof px); glReadPixels(0,0,1,1,GL_RGBA,GL_FLOAT,px); return 1; }
  case 3: { float w[4]={0.1f,0.2f,0.3f,0.4f}; check("draw constant rgba16f",w,4); return 1; }
  case 4: { GLuint t; glGenTextures(1,&t); glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D,t); glTexStorage2D(GL_TEXTURE_2D,1,GL_RGBA8,2,2);
    unsigned char d[16]; for(int i=0;i<4;i++){ d[4*i]=255; d[4*i+1]=128; d[4*i+2]=0; d[4*i+3]=255; } glTexSubImage2D(GL_TEXTURE_2D,0,0,0,2,2,GL_RGBA,GL_UNSIGNED_BYTE,d);
    target(GL_RGBA32F,4,4); glActiveTexture(GL_TEXTURE0); glBindTexture(GL_TEXTURE_2D,t);
    GLuint p=prog(VS,"#version 430 core\nlayout(binding=0) uniform sampler2D t; out vec4 o; void main(){ o=texture(t,vec2(0.5)); }"); glUseProgram(p); glDrawArrays(GL_TRIANGLES,0,3);
    memset(px,0,sizeof px); glReadPixels(0,0,1,1,GL_RGBA,GL_FLOAT,px); return 1; }
  case 5: { float w[4]={1,0.502f,0,1}; check("sample texture",w,4); return 1; }
  case 6: { GLuint b; glGenBuffers(1,&b); glBindBuffer(GL_UNIFORM_BUFFER,b); float u[8]={0,0,0,0, 0.6f,0.7f,0.8f,0.9f}; glBufferData(GL_UNIFORM_BUFFER,sizeof u,u,GL_DYNAMIC_DRAW); glBindBufferBase(GL_UNIFORM_BUFFER,3,b);
    target(GL_RGBA32F,4,4);
    GLuint p=prog(VS,"#version 430 core\nlayout(std140, binding=3) uniform CB { vec4 d[4096]; } cb; out vec4 o; void main(){ o=cb.d[1]; }"); glUseProgram(p); glDrawArrays(GL_TRIANGLES,0,3);
    memset(px,0,sizeof px); glReadPixels(0,0,1,1,GL_RGBA,GL_FLOAT,px); return 1; }
  case 7: { float w[4]={0.6f,0.7f,0.8f,0.9f}; check("uniform block",w,4); return 1; }
  case 8: { target(GL_RGBA32F,4,4); GLuint p=prog(VS,"#version 430 core\nuniform vec4 k; out vec4 o; void main(){ o=k; }"); glUseProgram(p);
    float k[4]={0.3f,0.1f,0.4f,0.15f}; glUniform4fv(glGetUniformLocation(p,"k"),1,k); glDrawArrays(GL_TRIANGLES,0,3); memset(px,0,sizeof px); glReadPixels(0,0,1,1,GL_RGBA,GL_FLOAT,px); return 1; }
  case 9: { float w[4]={0.3f,0.1f,0.4f,0.15f}; check("loose uniform",w,4); return 1; }
  case 10: { GLuint va,b; glGenVertexArrays(1,&va); glBindVertexArray(va); glGenBuffers(1,&b); glBindBuffer(GL_ARRAY_BUFFER,b);
    float v[3*6]={-1,-1, 0.2f,0.4f,0.6f,1,  3,-1, 0.2f,0.4f,0.6f,1,  -1,3, 0.2f,0.4f,0.6f,1}; glBufferData(GL_ARRAY_BUFFER,sizeof v,v,GL_STATIC_DRAW);
    glEnableVertexAttribArray(0); glVertexAttribPointer(0,2,GL_FLOAT,0,24,(void*)0); glEnableVertexAttribArray(1); glVertexAttribPointer(1,4,GL_FLOAT,0,24,(void*)8);
    target(GL_RGBA32F,4,4); GLuint p=prog("#version 430 core\nlayout(location=0) in vec2 pos; layout(location=1) in vec4 col; layout(location=0) out vec4 c; void main(){ c=col; gl_Position=vec4(pos,0,1); }",
      "#version 430 core\nlayout(location=0) in vec4 c; out vec4 o; void main(){ o=c; }"); glUseProgram(p); glDrawArrays(GL_TRIANGLES,0,3);
    memset(px,0,sizeof px); glReadPixels(0,0,1,1,GL_RGBA,GL_FLOAT,px); glBindVertexArray(0); return 1; }
  case 11: { float w[4]={0.2f,0.4f,0.6f,1}; check("vertex attributes",w,4); return 1; }
  case 12: printf("done, %d failed\n",fails); return 0;
  }
  return 0; }
static void* th(void* a){ wglj_start(); emscripten_exit_with_live_runtime(); return 0; }
int main(){ pthread_t t; pthread_create(&t,NULL,th,NULL); emscripten_exit_with_live_runtime(); return 0; }
