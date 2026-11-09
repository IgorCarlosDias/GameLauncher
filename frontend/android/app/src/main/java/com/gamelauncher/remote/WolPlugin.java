package com.gamelauncher.remote;

import android.content.Context;
import android.net.wifi.WifiManager;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.util.Enumeration;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Set;

/**
 * Plugin nativo Capacitor para disparo direto de Magic Packet Wake-on-LAN (UDP Broadcast)
 * a partir do próprio smartphone Android na rede local Wi-Fi / VPN.
 */
@CapacitorPlugin(name = "Wol")
public class WolPlugin extends Plugin {

    private static final int MAGIC_PACKET_SIZE = 102;
    private static final int BURST_COUNT = 3;
    private static final long BURST_DELAY_MS = 45L;

    @PluginMethod
    public void sendMagicPacket(final PluginCall call) {
        final String rawMac = call.getString("mac", "");
        final String explicitBroadcast = call.getString("broadcastIp", "");
        final String hostIp = call.getString("hostIp", "");
        final Integer reqPort = call.getInt("port", 9);
        final int primaryPort = (reqPort != null && reqPort > 0 && reqPort <= 65535) ? reqPort : 9;

        final String cleanHex = rawMac == null ? "" : rawMac.replaceAll("[^0-9A-Fa-f]", "").toUpperCase(Locale.ROOT);
        if (cleanHex.length() != 12 || "000000000000".equals(cleanHex) || "FFFFFFFFFFFF".equals(cleanHex)) {
            call.reject("Endereço MAC inválido. Use o formato AA:BB:CC:DD:EE:FF.");
            return;
        }

        final byte[] macBytes = new byte[6];
        final StringBuilder canonicalMac = new StringBuilder(17);
        for (int i = 0; i < 6; i++) {
            String byteHex = cleanHex.substring(i * 2, i * 2 + 2);
            macBytes[i] = (byte) Integer.parseInt(byteHex, 16);
            if (i > 0) canonicalMac.append(':');
            canonicalMac.append(byteHex);
        }

        final byte[] packetBytes = new byte[MAGIC_PACKET_SIZE];
        for (int i = 0; i < 6; i++) {
            packetBytes[i] = (byte) 0xFF;
        }
        for (int offset = 6; offset < MAGIC_PACKET_SIZE; offset += 6) {
            System.arraycopy(macBytes, 0, packetBytes, offset, 6);
        }

        final Context appContext = getContext() != null ? getContext().getApplicationContext() : null;

        Thread worker = new Thread(
            () -> {
                WifiManager.MulticastLock multicastLock = null;
                try {
                    if (appContext != null) {
                        WifiManager wifi = (WifiManager) appContext.getSystemService(Context.WIFI_SERVICE);
                        if (wifi != null) {
                            multicastLock = wifi.createMulticastLock("gamelauncher_wol_lock");
                            multicastLock.setReferenceCounted(false);
                            multicastLock.acquire();
                        }
                    }
                } catch (Exception ignored) {
                    // Continua mesmo sem MulticastLock
                }

                try {
                    Set<String> targets = collectBroadcastTargets(explicitBroadcast, hostIp);
                    int altPort = (primaryPort == 9) ? 7 : 9;
                    int[] ports = new int[] { primaryPort, altPort };

                    int sentCount = 0;
                    Exception lastError = null;
                    JSArray reachedTargets = new JSArray();
                    Set<String> recordedTargets = new LinkedHashSet<>();

                    try (DatagramSocket socket = new DatagramSocket()) {
                        socket.setBroadcast(true);
                        socket.setReuseAddress(true);

                        for (int burst = 0; burst < BURST_COUNT; burst++) {
                            for (String target : targets) {
                                try {
                                    InetAddress address = InetAddress.getByName(target);
                                    for (int p : ports) {
                                        DatagramPacket datagram = new DatagramPacket(
                                            packetBytes,
                                            packetBytes.length,
                                            address,
                                            p
                                        );
                                        socket.send(datagram);
                                        sentCount++;
                                    }
                                    if (recordedTargets.add(target)) {
                                        reachedTargets.put(target);
                                    }
                                } catch (Exception sendErr) {
                                    lastError = sendErr;
                                }
                            }

                            if (burst < BURST_COUNT - 1) {
                                try {
                                    Thread.sleep(BURST_DELAY_MS);
                                } catch (InterruptedException ie) {
                                    Thread.currentThread().interrupt();
                                    break;
                                }
                            }
                        }
                    }

                    if (sentCount == 0) {
                        String errMsg = lastError != null && lastError.getMessage() != null
                            ? lastError.getMessage()
                            : "Verifique se o Wi-Fi está ativo.";
                        call.reject("Falha ao transmitir Magic Packet UDP na rede local: " + errMsg);
                        return;
                    }

                    JSObject res = new JSObject();
                    res.put("success", true);
                    res.put("mac", canonicalMac.toString());
                    res.put("packetsSent", sentCount);
                    res.put("targets", reachedTargets);
                    call.resolve(res);
                } catch (Exception ex) {
                    call.reject("Erro ao abrir socket UDP Wake-on-LAN: " + ex.getMessage(), ex);
                } finally {
                    try {
                        if (multicastLock != null && multicastLock.isHeld()) {
                            multicastLock.release();
                        }
                    } catch (Exception ignored) {}
                }
            },
            "GameLauncher-WoL"
        );
        worker.start();
    }

    private static Set<String> collectBroadcastTargets(String explicitBroadcast, String hostIp) {
        Set<String> targets = new LinkedHashSet<>();

        if (explicitBroadcast != null) {
            String trimmed = explicitBroadcast.trim();
            if (isValidIpv4(trimmed)) {
                targets.add(trimmed);
            }
        }

        // Descobre os endereços de broadcast reais das interfaces de rede ativas do Android (Wi-Fi / VPN)
        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            while (interfaces != null && interfaces.hasMoreElements()) {
                NetworkInterface nif = interfaces.nextElement();
                if (nif == null || nif.isLoopback() || !nif.isUp()) continue;
                for (InterfaceAddress ia : nif.getInterfaceAddresses()) {
                    if (ia == null) continue;
                    InetAddress bcast = ia.getBroadcast();
                    if (bcast instanceof Inet4Address) {
                        String hostAddr = bcast.getHostAddress();
                        if (hostAddr != null && !hostAddr.isEmpty()) {
                            targets.add(hostAddr);
                        }
                    }
                }
            }
        } catch (Exception ignored) {}

        // Deriva sub-rede /24 a partir do IP LAN salvo do PC como candidato complementar
        if (hostIp != null) {
            String cleanHost = hostIp.trim();
            if (isPrivateLanIpv4(cleanHost)) {
                int lastDot = cleanHost.lastIndexOf('.');
                if (lastDot > 0) {
                    targets.add(cleanHost.substring(0, lastDot) + ".255");
                }
            }
        }

        targets.add("255.255.255.255");
        return targets;
    }

    private static boolean isValidIpv4(String ip) {
        if (ip == null || ip.isEmpty()) return false;
        String[] parts = ip.split("\\.");
        if (parts.length != 4) return false;
        try {
            for (String p : parts) {
                int v = Integer.parseInt(p);
                if (v < 0 || v > 255) return false;
            }
            return true;
        } catch (NumberFormatException e) {
            return false;
        }
    }

    private static boolean isPrivateLanIpv4(String ip) {
        if (!isValidIpv4(ip)) return false;
        String[] parts = ip.split("\\.");
        int a = Integer.parseInt(parts[0]);
        int b = Integer.parseInt(parts[1]);
        return a == 10 || (a == 172 && b >= 16 && b <= 31) || (a == 192 && b == 168);
    }
}
