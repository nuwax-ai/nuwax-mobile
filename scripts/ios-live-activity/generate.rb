#!/usr/bin/env ruby
# Generate a standalone archive project; this does not build or sign anything.
require 'xcodeproj'
require 'json'
require 'fileutils'
require 'optparse'

options = {}
OptionParser.new do |parser|
  parser.on('--bundle-id ID') { |value| options[:bundle] = value }
  parser.on('--team ID') { |value| options[:team] = value }
  parser.on('--host-profile NAME') { |value| options[:host_profile] = value }
  parser.on('--extension-profile NAME') { |value| options[:extension_profile] = value }
  parser.on('--output DIR') { |value| options[:output] = value }
end.parse!
%i[bundle team host_profile extension_profile].each do |key|
  abort "Missing --#{key.to_s.tr('_', '-')}" if options[key].to_s.empty?
end

root = File.expand_path('../..', __dir__)
output = File.expand_path(options[:output] || File.join(root, 'out/ios-live-activity'))
abort "Output already exists: #{output}" if File.exist?(output)
FileUtils.mkdir_p(output)
project = Xcodeproj::Project.new(File.join(output, 'NuwaxCallActivity.xcodeproj'))
host = project.new_target(:application, 'NuwaxCallActivityHost', :ios, '15.0')
widget = project.new_target(:app_extension, 'NuwaxCallActivity', :ios, '16.1')
host.add_dependency(widget)
embed = host.new_copy_files_build_phase('Embed App Extensions')
embed.dst_subfolder_spec = '13'
embed.add_file_reference(widget.product_reference).settings = { 'ATTRIBUTES' => ['RemoveHeadersOnCopy'] }
version = JSON.parse(File.read(File.join(root, 'manifest.json')))

[
  [host, 'native/ios-broadcast/HostApp.swift'],
  [widget, 'uni_modules/nuwax-voip/utssdk/app-ios/NuwaxCallActivityAttributes.swift'],
  [widget, 'native/ios-live-activity/NuwaxCallActivityWidget.swift']
].each do |target, source|
  destination = File.join(output, File.basename(source))
  FileUtils.cp(File.join(root, source), destination)
  target.source_build_phase.add_file_reference(project.main_group.new_file(File.basename(source)))
end

[host, widget].each do |target|
  is_widget = target == widget
  plist = {
    'CFBundleDisplayName' => is_widget ? '通话与会议' : 'Nuwax Activity Host',
    'CFBundleIdentifier' => '$(PRODUCT_BUNDLE_IDENTIFIER)',
    'CFBundleExecutable' => '$(EXECUTABLE_NAME)',
    'CFBundleName' => '$(PRODUCT_NAME)',
    'CFBundlePackageType' => is_widget ? 'XPC!' : 'APPL',
    'CFBundleShortVersionString' => version.fetch('versionName'),
    'CFBundleVersion' => version.fetch('versionCode').to_s
  }
  if is_widget
    plist['NSExtension'] = { 'NSExtensionPointIdentifier' => 'com.apple.widgetkit-extension' }
  else
    plist['UILaunchScreen'] = {}
    plist['NSSupportsLiveActivities'] = true
  end
  Xcodeproj::Plist.write_to_path(plist, File.join(output, "#{target.name}-Info.plist"))
  target.build_configurations.each do |config|
    config.build_settings.merge!({
      'PRODUCT_BUNDLE_IDENTIFIER' => is_widget ? "#{options[:bundle]}.activity" : options[:bundle],
      'SWIFT_VERSION' => '5.0',
      'IPHONEOS_DEPLOYMENT_TARGET' => is_widget ? '16.1' : '15.0',
      'TARGETED_DEVICE_FAMILY' => '1,2',
      'DEVELOPMENT_TEAM' => options[:team],
      'CODE_SIGN_STYLE' => 'Manual',
      'PROVISIONING_PROFILE_SPECIFIER' => is_widget ? options[:extension_profile] : options[:host_profile],
      'INFOPLIST_FILE' => "#{target.name}-Info.plist",
      'APPLICATION_EXTENSION_API_ONLY' => is_widget ? 'YES' : 'NO',
      'SKIP_INSTALL' => is_widget ? 'YES' : 'NO'
    })
  end
end
project.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(host)
scheme.set_launch_target(host)
scheme.save_as(project.path, 'NuwaxCallActivityHost', true)
puts "Generated #{output}; no build or signing was performed."
