# Single reader for this foreground application's own console. No hooks.
param([int]$Owner, [switch]$Check)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using Microsoft.Win32.SafeHandles;
public static class RouterInput {
    [StructLayout(LayoutKind.Explicit, Size=20)]
    public struct Event {
        [FieldOffset(0)] public ushort Type;
        [FieldOffset(4)] public int Down;
        [FieldOffset(8)] public ushort Repeat;
        [FieldOffset(10)] public ushort Key;
        [FieldOffset(14)] public ushort Unit;
        [FieldOffset(4)] public short X;
        [FieldOffset(6)] public short Y;
        [FieldOffset(8)] public uint Buttons;
        [FieldOffset(12)] public uint Mods;
        [FieldOffset(16)] public uint Flags;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Screen {public short W,H,X,Y,Attr,Left,Top,Right,Bottom,MaxX,MaxY;}
    [DllImport("kernel32")] static extern uint GetConsoleProcessList([Out] int[] list,int length);
    [DllImport("kernel32")] static extern bool AttachConsole(int pid);
    [DllImport("kernel32")] static extern bool FreeConsole();
    [DllImport("kernel32",CharSet=CharSet.Unicode)] static extern SafeFileHandle CreateFile(string name,uint access,int share,IntPtr sec,int mode,int attr,IntPtr tmpl);
    [DllImport("kernel32")] static extern bool GetConsoleMode(SafeFileHandle h,out uint mode);
    [DllImport("kernel32")] static extern bool SetConsoleMode(SafeFileHandle h,uint mode);
    [DllImport("kernel32")] static extern bool GetConsoleScreenBufferInfo(SafeFileHandle h,out Screen value);
    [DllImport("kernel32")] static extern uint WaitForSingleObject(SafeFileHandle h,int timeout);
    [DllImport("kernel32")] static extern bool ReadConsoleInputW(SafeFileHandle h,[Out] Event[] e,int size,out uint count);
    static SafeFileHandle Open(string name){return CreateFile(name,0xc0000000,3,IntPtr.Zero,3,0,IntPtr.Zero);}
    static bool ReadSize(out Screen s){
        using(var d=Open("CONOUT$")){
            if(d.IsInvalid){s=default(Screen);return false;}
            return GetConsoleScreenBufferInfo(d,out s);
        }
    }
    static bool Attached(int owner){
        var ids=new int[64];uint n=GetConsoleProcessList(ids,ids.Length);
        return n>0 && n<=ids.Length && Array.IndexOf(ids,owner)>=0;
    }
    const uint Required = 0x98u; // extended flags, window and mouse
    const uint Disabled = 0x247u; // processed, line, echo, quick edit and VT input
    static uint Desired(uint mode){return (mode|Required)&~Disabled;}
    static void Maintain(SafeFileHandle h){
        uint cur;
        if(GetConsoleMode(h,out cur)&&cur!=Desired(cur))SetConsoleMode(h,Desired(cur));
    }
    static int wheel;
    static string Encode(Event e,int left,int top,int cols,int rows){
        if(e.Type==1 && e.Down!=0)return "K "+e.Key+" "+e.Unit+" "+e.Flags;
        if(e.Type==4){
            int w=cols>1?cols:e.X,h=rows>1?rows:e.Y;
            return w>1&&h>1?"R "+w+" "+h:"R";
        }
        if(e.Type!=2)return null;
        int d=0;
        if(e.Flags==4){
            wheel-=(short)(e.Buttons>>16);
            d=wheel/120;wheel%=120;
            if(d==0)return null;
        }else if((e.Flags!=0 && e.Flags!=2) || (e.Buttons&1)!=1)return null;
        return (e.Flags==2?"B ":"M ")+(e.X-left)+" "+(e.Y-top)+" "+d;
    }
    public static bool Check(){
        return Desired(0x1e8u)==0x1b8u && Desired(0x38u)==0xb8u &&
          Desired(0x3ffu)==0x1b8u && Marshal.SizeOf(typeof(Event))==20 &&
          Encode(new Event{Type=2,X=13,Y=23,Buttons=1},3,5,120,30)=="M 10 18 0" &&
          Encode(new Event{Type=2,Flags=4,Buttons=0xff880000},0,0,120,30)=="M 0 0 1" &&
          Encode(new Event{Type=2,Flags=4,Buttons=60u<<16},0,0,120,30)==null &&
          Encode(new Event{Type=2,Flags=4,Buttons=60u<<16},0,0,120,30)=="M 0 0 -1" &&
          Encode(new Event{Type=2,Flags=4,Buttons=240u<<16},0,0,120,30)=="M 0 0 -2" &&
          Encode(new Event{Type=2,Flags=2,Buttons=1},0,0,120,30)=="B 0 0 0" &&
          Encode(new Event{Type=2,Flags=1},0,0,120,30)==null &&
          Encode(new Event{Type=1,Down=1,Unit=3,Key=67,Flags=8},0,0,120,30)=="K 67 3 8" &&
          Encode(new Event{Type=4,X=140,Y=42},0,0,140,42)=="R 140 42";
    }
    static volatile bool stop;
    public static void Run(int owner){
        using(var parent=Process.GetProcessById(owner)){
            if(parent.HasExited || !Console.IsOutputRedirected || !Console.IsInputRedirected)return;
            var output=new StreamWriter(Console.OpenStandardOutput(),System.Text.Encoding.ASCII);
            output.AutoFlush=true;
            var input=Console.OpenStandardInput();
            if(!Attached(owner)){FreeConsole();if(!AttachConsole(owner)||!Attached(owner))return;}
            output.WriteLine("PREPARED");
            if(input.ReadByte()!=49)return;
            var watch=new Thread(delegate(){try{input.ReadByte();}catch{}stop=true;});
            watch.IsBackground=true;watch.Start();
            using(var h=Open("CONIN$")){
                uint saved;
                Screen s=default(Screen);
                bool hasScreen=ReadSize(out s);
                if(h.IsInvalid||!GetConsoleMode(h,out saved))return;
                uint desired=Desired(saved);
                var batch=new Event[32];
                try{
                    // Mouse + extended flags. Disable Quick Edit, echo and VT input.
                    if(!SetConsoleMode(h,desired))return;
                    output.WriteLine("READY");
                    int lastW=hasScreen?s.Right-s.Left+1:0,lastH=hasScreen?s.Bottom-s.Top+1:0;
                    if(lastW>1&&lastH>1)output.WriteLine("R "+lastW+" "+lastH);
                    while(!stop&&!parent.HasExited){
                        uint result=WaitForSingleObject(h,150);
                        if(result==258){
                            Maintain(h);
                            Screen curScreen;
                            if(ReadSize(out curScreen)){
                                s=curScreen;hasScreen=true;
                                int w=s.Right-s.Left+1,r=s.Bottom-s.Top+1;
                                if(w>1&&r>1&&(w!=lastW||r!=lastH)){
                                    lastW=w;lastH=r;
                                    output.WriteLine("R "+w+" "+r);
                                }
                            }
                            continue;
                        }
                        uint count;
                        if(result!=0||!ReadConsoleInputW(h,batch,batch.Length,out count))return;
                        Screen nowScreen;
                        bool valid=ReadSize(out nowScreen);
                        if(valid){s=nowScreen;hasScreen=true;}
                        int cw=hasScreen?s.Right-s.Left+1:lastW,ch=hasScreen?s.Bottom-s.Top+1:lastH;
                        bool resized=false;
                        for(int i=0;i<count;i++)if(batch[i].Type==4)resized=true;
                        if(resized)Maintain(h);
                        // Update the viewport before interpreting clicks from
                        // this batch. The buffer dimensions can exceed the viewport.
                        if(valid&&cw>1&&ch>1&&(cw!=lastW||ch!=lastH)){
                            lastW=cw;lastH=ch;
                            output.WriteLine("R "+cw+" "+ch);
                        }else if(resized&&!valid){
                            lastW=lastH=0;
                            output.WriteLine("R");
                        }
                        for(int i=0;i<count;i++){
                            if(batch[i].Type==4)continue;
                            if(!valid&&resized&&batch[i].Type==2)continue;
                            string msg=Encode(batch[i],hasScreen?s.Left:0,hasScreen?s.Top:0,cw,ch);
                            if(msg!=null)output.WriteLine(msg);
                        }
                    }
                }finally{SetConsoleMode(h,saved);}
            }
        }
    }
}
"@
if ($Check) {
    if (![RouterInput]::Check()) { throw "Console input self-test failed" }
    Write-Output 'Input records OK'
} else {
    if ($Owner -le 0) {throw 'Console owner required'}
    [RouterInput]::Run($Owner)
}
