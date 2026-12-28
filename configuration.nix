{ config, pkgs, master-pkgs, unstable-pkgs, ... }:

let
  mkuser = usrname: {
    isNormalUser = true;
    description = usrname;
    extraGroups = [ "networkmanager" "wheel" "config" "dialout" "input" "uinput" "plugdev" "video" "render" ];
  };
  autologin = user: {
    overrideStrategy = "asDropin";
    serviceConfig = {
      ExecStart = [
        ""
        "${pkgs.util-linux}/sbin/agetty --autologin ${user} --noclear %I $TERM"
      ];
      Type = "oneshot";
      RemainAfterExit = false;
      Restart = "no";
    };
  };
in {
  imports =
    [ # Include the results of the hardware scan.
      ./hardware-configuration.nix # Generate this with 'nixos-generate-config'
      ./packages.nix
    ];

  # Ensure /tmp works normally
  boot.tmp.useTmpfs = true;

  # Just in case
  zramSwap.enable = true;

  programs.appimage = { # Execute appimages normally
    enable = true;
    binfmt = true;
  };
  programs.nix-ld.enable = true; # Be able to execute programs normally

  # Add /bin to the path
  environment.sessionVariables = {
    PATH = [ "/bin" ];
  };

  services.pcscd.enable = true; # Enable passkey daemon

  services.udev.packages = [
    # For physical passkeys
    pkgs.yubikey-personalization
    pkgs.libu2f-host
    # Because necessary
    master-pkgs.saleae-logic-2
  ];

  # Enable upower
  services.upower.enable = true;

  # Disable handling of the power button
  services.logind.settings.Login.HandlePowerKey = "ignore";

  # Add extra groups
  users.groups = {
    config = {};
    plugdev = {};
  };
  # Define user accounts. Don't forget to set a password with 'sudo passwd username'.
  users.users.grapefru14 = mkuser "Grapefru14";
  # Add config access to root
  users.users.root = {
    extraGroups = [ "config" ];
  };

  # Auto logins
  systemd.services."getty@tty1" = autologin "grapefru14";

  # Enable the keyring
  services.gnome.gnome-keyring.enable = true;
  security.pam.services.login.enableGnomeKeyring = true;

  # Bluetooth
  hardware.bluetooth = {
    enable = true;
    powerOnBoot = true;
  };
  services.blueman.enable = true; # bluetooth gui
  # Disable the applet/system tray icon
  environment.etc."xdg/autostart/blueman.desktop".text = ''
    [Desktop Entry]
    Hidden=true
  '';

  # Sound settings
  security.rtkit.enable = true; # Enable RealtimeKit for audio purposes

  services.pulseaudio.enable = false;
  services.pipewire = {
    enable = true;
    alsa.enable = true;
    alsa.support32Bit = true;
    pulse.enable = true;
    jack.enable = true;
    wireplumber.enable = true;

    wireplumber.extraConfig."11-bluetooth-policy" = {
      "wireplumber.settings" = {
        "bluetooth.autoswitch-to-headset-profile" = false;
      };
    };
  };

  # Input remapping service
  services.input-remapper.enable = true;
  services.input-remapper.enableUdevRules = true;

  # Rotation sensor
  hardware.sensor.iio.enable = true;

  # Enable printing
  services.printing.enable = true;
  services.avahi = { # Printer discovery
    enable = true;
    nssmdns4 = true;
    openFirewall = true;
  };
  services.printing.drivers = [ pkgs.canon-cups-ufr2 ];

  # Bootloader
  boot.loader.systemd-boot.enable = true;
  boot.loader.efi.canTouchEfiVariables = true;
  boot.loader.systemd-boot.configurationLimit = 20;

  # Enable networking
  networking.networkmanager.enable = true;
  # networking.wireless.enable = true;  # Enables wireless support via wpa_supplicant.

  networking.firewall = {
    enable = true;
    allowedTCPPortRanges = [
      { from = 1714; to = 1764; } # KDE Connect
    ];
    allowedUDPPortRanges = [
      { from = 1714; to = 1764; } # KDE Connect
    ];
  };

  networking.hostName = "grapey"; # Define your hostname.

  # Configure network proxy if necessary
  # networking.proxy.default = "http://user:password@proxy:port/";
  # networking.proxy.noProxy = "127.0.0.1,localhost,internal.domain";

  # Set your time zone.
  time.timeZone = "Australia/Sydney";

  # Select internationalisation properties.
  i18n.defaultLocale = "en_AU.UTF-8";

  i18n.extraLocaleSettings = {
    LC_ADDRESS = "en_AU.UTF-8";
    LC_IDENTIFICATION = "en_AU.UTF-8";
    LC_MEASUREMENT = "en_AU.UTF-8";
    LC_MONETARY = "en_AU.UTF-8";
    LC_NAME = "en_AU.UTF-8";
    LC_NUMERIC = "en_AU.UTF-8";
    LC_PAPER = "en_AU.UTF-8";
    LC_TELEPHONE = "en_AU.UTF-8";
    LC_TIME = "en_AU.UTF-8";
  };

  # Configure keymap in X11
  services.xserver.xkb = {
    layout = "au";
    variant = "";
  };

  # The desktop environment stuff
  programs.niri = {
    enable = true;
    package = unstable-pkgs.niri;
  };
  security.polkit.enable = true;
  xdg.portal = {
    enable = true;
    wlr.enable = true;
    extraPortals = [
      pkgs.xdg-desktop-portal-gnome
      pkgs.xdg-desktop-portal-gtk
    ];
    config.niri = {
      default = [ "gnome" "gtk" ];
      "org.freedesktop.impl.portal.Access" = [ "gtk" ];
      "org.freedesktop.impl.portal.Notification" = [ "gtk" ];
      "org.freedesktop.impl.portal.Secret" = [ "gnome-keyring" ];
      "org.freedesktop.impl.portal.Screenshot" = [ "wlr" ];
    };
  };

  # Misc nix stuff
  nix.settings = {
    experimental-features = [ "nix-command" "flakes" ];
    connect-timeout = 5;
    fallback = true;
    download-buffer-size = 268435456;
  };
  nixpkgs.config.allowUnfree = true;
  nix.optimise.automatic = true; # Dedupe nix stores

  # Misc other stuff
  programs.fuse.userAllowOther = true;
  hardware.graphics.enable = true;
  hardware.uinput.enable = true;

  # Add extra udev rules
  services.udev.extraRules = ''
    SUBSYSTEM=="usb", ATTR{idVendor}=="0d28", ATTR{idProduct}=="0204", MODE="0666", GROUP="plugdev"
    KERNEL=="hidraw*", ATTRS{idVendor}=="0d28", ATTRS{idProduct}=="0204", MODE="0666", GROUP="plugdev"
    KERNEL=="hidraw*", SUBSYSTEM=="hidraw", MODE="0660", GROUP="input"
  '';

  # Some programs need SUID wrappers, can be configured further or are
  # started in user sessions.
  # programs.mtr.enable = true;
  # programs.gnupg.agent = {
  #   enable = true;
  #   enableSSHSupport = true;
  # };

  # Some commands for searching, better outputs, etc.
  programs.nh = {
    enable = true;
    package = unstable-pkgs.nh;
  };

  # The release this system was first built from (allows backwards compatability for databases and such)
  # You do not need to change this value, and it's recommended to leave it alone.
  # Before changing this value read the documentation for this option
  # (e.g. man configuration.nix or on https://nixos.org/nixos/options.html).
  system.stateVersion = "25.11";
}
