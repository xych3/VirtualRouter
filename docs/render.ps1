# Rasterize console cells from stdin. No desktop capture, profiles or file output.
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Console]::InputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -ReferencedAssemblies System.Drawing,System.Web.Extensions -TypeDefinition @'
using System;
using System.IO;
using System.Drawing;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Web.Script.Serialization;

public static class ConsoleImage {
    public class Run {
        public string text;
        public int fg, bg;
        public bool bold;
        public int[] widths;
    }
    public class Screen {
        public int cols;
        public Run[][] rows;
    }
    const int W=14,H=32,Pad=12;
    static Color Ink(int rgb) { return Color.FromArgb(unchecked((int)0xff000000)|rgb); }

    static void Draw(Screen screen,Font[] fonts) {
        using(var image=new Bitmap(W*screen.cols+2*Pad,H*screen.rows.Length+2*Pad,PixelFormat.Format24bppRgb))
        using(var g=Graphics.FromImage(image))
        using(var brush=new SolidBrush(Ink(0)))
        using(var align=new StringFormat(StringFormat.GenericTypographic))
        using(var bytes=new MemoryStream()) {
            g.Clear(Ink(0x0d1626));
            g.TextRenderingHint=TextRenderingHint.AntiAliasGridFit;
            align.Alignment=align.LineAlignment=StringAlignment.Center;
            int y=Pad;
            foreach(var row in screen.rows) {
                int x=Pad;
                foreach(var run in row) {
                    int width=0;
                    foreach(int n in run.widths)width+=n*W;
                    brush.Color=Ink(run.bg);
                    g.FillRectangle(brush,x,y,width,H);
                    brush.Color=Ink(run.fg);
                    int pos=0;
                    foreach(int cells in run.widths) {
                        int n=Char.IsSurrogatePair(run.text,pos)?2:1;
                        string glyph=run.text.Substring(pos,n);
                        pos+=n;
                        int w=cells*W,code=glyph[0];
                        if(code==0x2588)g.FillRectangle(brush,x,y,w,H);
                        else if(code==0x258f)g.FillRectangle(brush,x,y,2,H);
                        else if(code==0x2500)g.FillRectangle(brush,x,y+H/2,w,2);
                        else if(code!=32) {
                            int face=(cells==2?2:0)+(run.bold?1:0);
                            g.DrawString(glyph,fonts[face],brush,x+w/2,y+H/2,align);
                        }
                        x+=w;
                    }
                }
                if(x!=Pad+W*screen.cols)throw new Exception("Console width mismatch");
                y+=H;
            }
            image.Save(bytes,ImageFormat.Png);
            Console.WriteLine(Convert.ToBase64String(bytes.ToArray()));
        }
    }
    public static void Render(string json) {
        var screens=new JavaScriptSerializer().Deserialize<Screen[]>(json);
        using(var latin=new Font("Consolas",24,FontStyle.Regular,GraphicsUnit.Pixel))
        using(var strong=new Font("Consolas",24,FontStyle.Bold,GraphicsUnit.Pixel))
        using(var cjk=new Font("Microsoft YaHei",21,FontStyle.Regular,GraphicsUnit.Pixel))
        using(var heavy=new Font("Microsoft YaHei",21,FontStyle.Bold,GraphicsUnit.Pixel)) {
            if(latin.FontFamily.GetName(1033)!="Consolas"||cjk.FontFamily.GetName(1033)!="Microsoft YaHei")throw new Exception("Missing console fonts");
            foreach(var screen in screens)Draw(screen,new[]{latin,strong,cjk,heavy});
        }
    }
}
'@
[ConsoleImage]::Render([Console]::In.ReadToEnd())
