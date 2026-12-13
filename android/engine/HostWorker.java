package org.iskra.direct;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.zip.ZipFile;

/** Test Android's packaged scripts (from the actual APK) in an isolated host VM. */
public class HostWorker {
    public static void main(String[] args) throws Exception {
        SecureRandom rng = new SecureRandom();
        try (ZipFile apk = new ZipFile(args[0]); IskraJs vm = new IskraJs();
             BufferedReader stdin = new BufferedReader(new InputStreamReader(System.in,StandardCharsets.UTF_8))) {
            for(String script:new String[]{"runtime","vendor/nacl","protocol","mesh","worker"}) {
                vm.eval(new String(apk.getInputStream(apk.getEntry("assets/engine/"+script+".js")).readAllBytes(),
                    StandardCharsets.UTF_8));
            }
            String line;
            while((line=stdin.readLine())!=null) {
                String[] fields=line.split(" ",-1);
                String data=new String(Base64.getDecoder().decode(fields[2]),StandardCharsets.UTF_8);
                if ("boot".equals(fields[0])) {
                    System.out.println(vm.call("iskraBoot",data));
                }else {
                    byte[] seed=new byte[32];rng.nextBytes(seed);
                    StringBuilder hex=new StringBuilder();
                    for(byte b:seed)hex.append(String.format("%02x",b));
                    System.out.println(vm.call("iskraStep",fields[0],fields[1],data,hex.toString()));
                }
            }
        }
    }
}
