using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

// Windows MIB_IF_ROW2 (netioapi.h). The table starts after an aligned count.
// Keep tunnel counters separate from physical totals. Never return device identifiers beyond local interface indexes.
public static class InterfaceCounters {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct Row {
        public ulong Luid;
        public uint Index;
        public Guid Id;
        [MarshalAs(UnmanagedType.ByValTStr,SizeConst=257)] public string Alias;
        [MarshalAs(UnmanagedType.ByValTStr,SizeConst=257)] public string Description;
        public uint AddressLength;
        [MarshalAs(UnmanagedType.ByValArray,SizeConst=64)] public byte[] Addresses;
        public uint Mtu, Type, Tunnel, Medium, PhysicalMedium, Access, Direction;
        public byte Flags;
        public uint OperStatus, AdminStatus, Media;
        public Guid Network;
        public uint Connection;
        public ulong SpeedOut, SpeedIn, InOctets;
        [MarshalAs(UnmanagedType.ByValArray,SizeConst=8)] public ulong[] OtherIn;
        public ulong OutOctets;
        [MarshalAs(UnmanagedType.ByValArray,SizeConst=8)] public ulong[] OtherOut;
    }
    [DllImport("iphlpapi.dll")] static extern uint GetIfTable2(out IntPtr table);
    [DllImport("iphlpapi.dll")] static extern void FreeMibTable(IntPtr table);
    static readonly int size=Marshal.SizeOf(typeof(Row));
    static int Offset(string name){return Marshal.OffsetOf(typeof(Row),name).ToInt32();}
    static readonly int kind=Offset("Type"), flags=Offset("Flags"), status=Offset("OperStatus"),
        receive=Offset("InOctets"),send=Offset("OutOctets"),index=Offset("Index");
    static readonly int alias=Offset("Alias");
    public static string Mesh="[]",Tun="[]";
    public static string Read(){
        IntPtr table;
        if(GetIfTable2(out table)!=0)throw new InvalidOperationException();
        try{
            int n=Marshal.ReadInt32(table);
            if(n<0||n>65536||size!=1352)throw new InvalidOperationException("Unexpected interface table");
            var list=new List<string>();var mesh=new List<string>();var tun=new List<string>();
            for(int i=0;i<n;i++){
                var p=IntPtr.Add(table,8+i*size);
                int type=Marshal.ReadInt32(p,kind);
                if(Marshal.ReadInt32(p,status)!=1||type==24)continue;
                var name=Marshal.PtrToStringUni(IntPtr.Add(p,alias));
                List<string> bucket;
                if(String.Equals(name,"Tailscale",StringComparison.OrdinalIgnoreCase))bucket=mesh;
                else if(String.Equals(name,"VirtualRouter",StringComparison.OrdinalIgnoreCase))bucket=tun;
                else if((Marshal.ReadByte(p,flags)&0x83)==1&&type!=131)bucket=list;
                else continue;
                bucket.Add("["+Marshal.ReadInt32(p,index)+","+Marshal.ReadInt64(p,send)+","+Marshal.ReadInt64(p,receive)+"]");
            }
            Mesh="["+String.Join(",",mesh)+"]";
            Tun="["+String.Join(",",tun)+"]";
            return "["+String.Join(",",list)+"]";
        }finally{FreeMibTable(table);}
    }
}
